use crate::app_config::AppType;
use serde::Serialize;
use std::path::Path;
use std::time::{Duration, Instant};
use sysinfo::{Pid, Process, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

pub(crate) fn supports_shutdown(app: &AppType) -> bool {
    matches!(
        app,
        AppType::Claude
            | AppType::ClaudeDesktop
            | AppType::Codex
            | AppType::Gemini
            | AppType::GrokBuild
            | AppType::Agy
    )
}

fn executable_matches(exe: &Path, app: &AppType) -> bool {
    let Some(file) = exe.file_name() else {
        return false;
    };
    let name = file.to_string_lossy().to_ascii_lowercase();
    let name = name.trim_end_matches(".exe");
    let parent = exe.parent().unwrap_or(Path::new(""));
    match app {
        AppType::Codex => matches!(
            name,
            "codex"
                | "codex-aarch64-apple-darwin"
                | "codex-x86_64-apple-darwin"
                | "codex-aarch64-unknown-linux-musl"
                | "codex-x86_64-unknown-linux-musl"
                | "codex-aarch64-pc-windows-msvc"
                | "codex-x86_64-pc-windows-msvc"
        ),
        AppType::Gemini => name == "gemini",
        AppType::Claude | AppType::ClaudeDesktop => {
            let desktop = name == "claude-desktop"
                || (name == "claude"
                    && exe.components().any(|part| {
                        part.as_os_str().eq_ignore_ascii_case("Claude.app")
                            || part.as_os_str().eq_ignore_ascii_case("AnthropicClaude")
                            || part.as_os_str().to_string_lossy().starts_with("Claude_")
                    }));
            if app == &AppType::ClaudeDesktop {
                return desktop;
            }
            (name == "claude" && !desktop)
                || (parent.ends_with(".local/share/claude/versions")
                    && name.starts_with(|c: char| c.is_ascii_digit()))
        }
        AppType::GrokBuild => {
            matches!(name, "grok" | "grok-build")
                || (parent.ends_with(".grok/bin")
                    && name
                        .strip_prefix("grok-")
                        .is_some_and(|version| version.starts_with(|c: char| c.is_ascii_digit())))
                || (parent.ends_with(".grok/downloads") && name.starts_with("grok-"))
        }
        AppType::Agy => matches!(name, "agy" | "antigravity"),
        _ => false,
    }
}

fn process_matches(process: &Process, app: &AppType) -> bool {
    let Some(exe) = process.exe() else {
        return false;
    };
    if executable_matches(exe, app) {
        return true;
    }
    let is_node = exe.file_name().is_some_and(|name| {
        name.eq_ignore_ascii_case("node") || name.eq_ignore_ascii_case("node.exe")
    });
    is_node
        && process
            .cmd()
            .get(1)
            .is_some_and(|script| node_entry_matches(Path::new(script), app))
}

fn node_entry_matches(script: &Path, app: &AppType) -> bool {
    let (command, entry) = match app {
        AppType::Gemini => ("gemini", "node_modules/@google/gemini-cli/dist/index.js"),
        AppType::Claude => ("claude", "node_modules/@anthropic-ai/claude-code/cli.js"),
        AppType::Codex => ("codex", "node_modules/@openai/codex/bin/codex.js"),
        _ => return false,
    };
    script.ends_with(entry)
        || (script.file_name().is_some_and(|name| name == command)
            && script
                .canonicalize()
                .is_ok_and(|path| path.ends_with(entry)))
}

fn refresh(system: &mut System) {
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_user(UpdateKind::OnlyIfNotSet)
            .with_exe(UpdateKind::OnlyIfNotSet)
            .with_cmd(UpdateKind::OnlyIfNotSet),
    );
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShutdownResult {
    requested: usize,
    remaining: usize,
}

pub(crate) fn close_instances(app: &AppType) -> Result<ShutdownResult, String> {
    if !supports_shutdown(app) {
        return Err("Closing instances is unavailable for this application.".into());
    }

    close_owned_matching(|process| process_matches(process, app))
}

fn close_owned_matching(matches: impl Fn(&Process) -> bool) -> Result<ShutdownResult, String> {
    let me = Pid::from_u32(std::process::id());
    let mut system = System::new();
    refresh(&mut system);
    let owner = system
        .process(me)
        .and_then(|p| p.user_id())
        .cloned()
        .ok_or("Could not identify the current process owner.")?;
    let matching = |p: &&Process| {
        p.pid() != me
            && p.user_id() == Some(&owner)
            && matches(p)
            && p.status() != sysinfo::ProcessStatus::Zombie
    };
    let mut requested = 0;
    for process in system.processes().values().filter(matching) {
        #[cfg(windows)]
        let signalled = process.kill();
        #[cfg(not(windows))]
        let signalled = process.kill_with(sysinfo::Signal::Term).unwrap_or(false);
        requested += usize::from(signalled);
    }

    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        refresh(&mut system);
        let remaining = system.processes().values().filter(matching).count();
        if remaining == 0 || requested == 0 || Instant::now() >= deadline {
            return Ok(ShutdownResult {
                requested,
                remaining,
            });
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

#[tauri::command]
pub(crate) async fn close_agent_instances(app: String) -> Result<ShutdownResult, String> {
    let app = app.parse::<AppType>().map_err(|error| error.to_string())?;
    tokio::task::spawn_blocking(move || close_instances(&app))
        .await
        .map_err(|_| "Could not close the agent instances.".to_string())?
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn closes_each_matching_instance_and_leaves_unrelated_processes_running() {
        let mut first = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let mut second = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let mut unrelated = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let ids = [first.id(), second.id()];
        let result = close_owned_matching(|process| ids.contains(&process.pid().as_u32()));
        let unrelated_running = unrelated.try_wait().unwrap().is_none();
        for child in [&mut first, &mut second, &mut unrelated] {
            let _ = child.kill();
            let _ = child.wait();
        }
        let result = result.unwrap();
        assert_eq!(result.requested, 2);
        assert_eq!(result.remaining, 0);
        assert!(unrelated_running);
    }

    #[test]
    fn matches_a_global_npm_launcher_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let entry = dir
            .path()
            .join("node_modules/@google/gemini-cli/dist/index.js");
        std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
        std::fs::write(&entry, "").unwrap();
        let launcher = dir.path().join("gemini");
        std::os::unix::fs::symlink(&entry, &launcher).unwrap();
        assert!(node_entry_matches(&launcher, &AppType::Gemini));
        assert!(!node_entry_matches(&launcher, &AppType::Codex));
    }

    #[test]
    fn recognizes_versioned_native_installs() {
        let claude = Path::new("/home/me/.local/share/claude/versions/2.1.146");
        let grok = Path::new("/home/me/.grok/bin/grok-1.1.0");
        assert!(executable_matches(claude, &AppType::Claude));
        assert!(!executable_matches(claude, &AppType::ClaudeDesktop));
        assert!(executable_matches(grok, &AppType::GrokBuild));
        assert!(!executable_matches(
            Path::new("/tmp/grok-1.1.0"),
            &AppType::GrokBuild
        ));
    }

    #[test]
    fn matches_codex_binary_names_exactly() {
        assert!(executable_matches(Path::new("codex"), &AppType::Codex));
        assert!(executable_matches(Path::new("Codex.exe"), &AppType::Codex));
        assert!(!executable_matches(
            Path::new("codex-proxy"),
            &AppType::Codex
        ));
        assert!(!executable_matches(Path::new("codex"), &AppType::Gemini));
    }
}

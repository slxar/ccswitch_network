# CC Switch Network

CC Switch Network is an MIT-licensed fork of [CC Switch](https://github.com/farion1231/cc-switch). It keeps the original **Direct**, **Routing**, and **Aggregation** modes and adds remote administration, account controls, and tools for testing providers and models.

[Download for Apple Silicon](https://github.com/slxar/ccswitch_network/releases/latest) · [macOS launch help](#if-macos-cannot-verify-the-developer) · [Run from source](#run-from-source)

## What this fork adds

| Task | Where to start |
| --- | --- |
| [Manage another machine over HTTPS](#connect-from-another-device) | **Settings → Network → Remote access** on the host |
| [Test a provider and inspect its usage](#check-a-provider) | Provider card → **⋯ → Test provider** or **Usage details** |
| [Run concurrent model tests and compare fingerprints](#compare-models) | **Provider Testing** |
| [Check one login, its quota, and its subscription](#check-an-individual-account) | **Authorization Center** → account → **⋯** |
| [Show reset and expiry times in two time zones](#check-an-individual-account) | **Settings → General → Additional time zone** |
| [Redeem a Codex banked reset](#use-a-codex-banked-reset) | Codex quota → **Use banked reset** |
| [Close agents after a configuration change](#apply-a-provider-or-account-change) | Provider tab or switch notification → **Close all instances** |
| [Keep Codex logins and histories separate](#isolated-codex-cli-profiles) | ChatGPT account or linked official Codex provider → **Isolated Codex CLI** |
| [Reload a desktop login on macOS](#isolated-codex-cli-profiles) | Official account switch warning → **Restart ChatGPT** |
| [Update from this fork](#upstream-syncs-and-releases) | **Settings → About** |

## Download for Apple Silicon

Download the **app ZIP** from [GitHub Releases](https://github.com/slxar/ccswitch_network/releases/latest) for an Apple Silicon Mac running macOS 12 or later. Choose the ZIP for in-app updates. A standalone arm64 executable is also available.

1. In Terminal, calculate the SHA-256 of the downloaded ZIP. If several versions appear, use the line for the file you just downloaded.

   ```sh
   shasum -a 256 "$HOME"/Downloads/CC-Switch-Network-v*-macos-arm64.app.zip
   ```

2. Compare the entire hash with the entry for that filename in the release notes. **Stop if they differ.**
3. Extract the ZIP, move `CC Switch Network.app` to `/Applications`, then open it.

### If macOS cannot verify the developer

The app is ad hoc signed and has no Apple notarization. If macOS blocks the first launch because it cannot verify the developer, try opening the app once, then go to **System Settings → Privacy & Security → Open Anyway**. See [Apple’s instructions](https://support.apple.com/en-us/102445).

If you trust this release and have verified the ZIP above, you can instead run the following in Terminal. It checks the app’s signature, removes the quarantine attribute only from this app bundle, then opens it.

```sh
app="/Applications/CC Switch Network.app"
/usr/bin/codesign --verify --deep --strict "$app" &&
  /usr/bin/xattr -dr com.apple.quarantine "$app" &&
  /usr/bin/open "$app"
```

An ad hoc signature checks the bundle’s integrity but cannot establish who published it. **Stop if signature verification fails or macOS reports damage or malware.** Leave Gatekeeper enabled.

## Connect from another device

1. On the machine running CC Switch Network, open **Settings → Network → Remote access** and save a password of at least 12 characters.
2. Enter the host’s private LAN IPv4 address and choose **Start remote access**. Leaving the address blank limits access to the host itself. The default HTTPS port is `17777`.
3. On the other device, open the displayed HTTPS address. Check the self-signed certificate’s SHA-256 fingerprint against the one on the host before entering the password.
4. Use the shared interface to edit and switch providers, configure routing and failover, check supported accounts, run tests, inspect usage, and manage MCP servers, skills, prompts, sessions, and settings. Database import and export use files on the browser device.

**Treat browser access as administrator access.** It can expose API keys and change or delete host data. Use a trusted private network and keep the port off the public internet. Failed sign-ins are rate-limited. Sign out when done. Stop remote access on the host before changing its password. Quitting CC Switch Network also stops the server.

## Check a provider

Open **⋯** on a supported provider card.

- **Test provider** checks connectivity or sends a short prompt to a model you select or enter. Inspect the elapsed time and HTTP status when available.
- **Usage details** shows the last **5 hours** and **7 days** for that provider and tool. Compare request counts, success rate, input, output, total and cache read/write tokens, and estimated cost.

These totals cover requests recorded locally. Direct traffic can be missing. For the allowance reported by the service, open the linked account in **Authorization Center**.

## Compare models

In **Provider Testing**, choose a tool and provider, then select a model or enter its ID. Tests send real requests and may consume quota.

- **Custom prompt** accepts up to 12,000 characters. Start another test while the first runs to compare independent results, status, and duration. Streamed replies are assembled into the final response, with partial results marked. **Clear finished** leaves running tests alone.
- **Model fingerprint** loads reference data from [Dubias](https://lm.ikale.io/) and sends three challenges to the selected provider in parallel. It waits for all three to finish, excludes failed or incomplete replies, and scores valid samples locally. Inspect each sample, the reference version, and up to five closest matches. Confidence requires three valid replies. Similarity alone cannot prove a model’s identity.

## Check an individual account

In **Authorization Center**, open **⋯** beside the login you want to check. **Test account** and **Usage details** target that account without changing the default.

- ChatGPT supports a model request. Other checks depend on the service, including Claude, GitHub Copilot, xAI, Kimi, Antigravity, WorkBuddy, CodeBuddy, DeepSeek Harness, and Qoder. Some integrations can report only a saved snapshot or local sign-in state.
- Review available quota windows, credits, balances, and exact reset times, including when **100% remains**. ChatGPT also shows the subscription expiry when supplied. Date-only values stay date-only.
- Choose **Settings → General → Additional time zone** to see local time and a second zone in account rows and usage details. Reset and expiry timestamps include seconds when available. Matching times share one line. Choose **Off** to return to local time only.

### Use a Codex banked reset

For eligible native or managed ChatGPT logins, review the available resets in the Codex quota display. **Use banked reset** asks for confirmation before spending the earliest-expiring eligible reset. This can change the weekly renewal time. The request uses CC Switch Network’s global proxy when configured, then refreshes quota.

## Apply a provider or account change

If an agent still uses the previous configuration, save your work and choose **Close all instances** on the provider tab or in the notification after a switch or edit. Confirm to close **all matching instances of that tool for your OS user**, including sessions using other providers. Reopen the tool to load the change.

### Isolated Codex CLI profiles

> Profiles and the macOS login restart require a build containing [6af9597](https://github.com/slxar/ccswitch_network/commit/6af9597396dc26befc8b801ca7cef2f1e7412739). The [v4.0.66 release](https://github.com/slxar/ccswitch_network/releases/tag/v4.0.66%2Bnetwork.5a9975229a94) predates these additions.

On the macOS or Linux host, use a Codex CLI that supports `app-server --listen unix://` and `--remote`. Open **Isolated Codex CLI** from a linked official Codex provider or **Authorization Center → ChatGPT → ⋯**.

1. Choose **Sign in** and complete native browser login for the intended account and workspace. Each profile has its own `CODEX_HOME` for login, settings, and local history.
2. Choose **Verify** to check identity, workspace, plan, available models, and rate limits. A mismatched identity or workspace blocks terminal launch.
3. Choose **Open terminal** to start a session. Multiple profiles can run at once. Each uses a private local Codex app server and connects directly, leaving shared routing and desktop login unchanged.
4. **Stop** shuts down that profile’s server. Quitting CC Switch Network stops all managed servers. Saved profiles and history remain available.

For a **regular official account switch**, CC Switch Network checks the saved login and refreshes account-specific data. If the macOS desktop client may still hold the old login, save your work and confirm **Restart ChatGPT** to quit and reopen the signed desktop app. Reload IDE extensions separately. These controls do not replace an active desktop session’s account in place or fail over between official logins.

## Upstream syncs and releases

A daily sync follows the upstream `main` branch, including changes between releases. Successful updates publish macOS arm64 builds with an increasing Network version even when the upstream version stays the same. Release notes identify the upstream and Network commits and list SHA-256 hashes. The source version tracks upstream.

**Settings → About** checks [this fork’s releases](https://github.com/slxar/ccswitch_network/releases). The Apple Silicon app can download, verify, and install a signed update and restart. Updater signature verification is separate from Apple notarization. For older builds without in-app updates, install the app ZIP once. For standalone executables, download each update from the release page.

## Run from source

Install Node.js and Rust using the versions in `.node-version` and `rust-toolchain.toml`. Install pnpm using the version in `package.json` and follow the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating system.

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

On an Apple Silicon Mac, build a production app bundle with this command.

```sh
pnpm exec tauri build --target aarch64-apple-darwin --bundles app
```

## Gemini OAuth refresh

To let the app refresh a Gemini OAuth token, set `CC_SWITCH_GEMINI_OAUTH_CLIENT_ID` and `CC_SWITCH_GEMINI_OAUTH_CLIENT_SECRET` in the application environment. Use the OAuth client that issued the refresh token. You can also refresh the login from Gemini CLI.

## License

See [LICENSE](LICENSE) for the upstream MIT license and copyright notice.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CONFIG_FILE = "src-tauri/tauri.conf.json";
const TARGET = "aarch64-apple-darwin";
const REPOSITORY = "https://github.com/slxar/ccswitch_network";

function versionParts(version) {
  const match =
    /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[\w.-]+)?$/.exec(version);
  if (!match) throw new Error("Expected a stable release version");
  return match.slice(1, 4).map(BigInt);
}

export function nextNetworkVersion(upstreamVersion, previousTag) {
  const upstream = versionParts(upstreamVersion);
  if (!previousTag) return upstream.join(".");
  const previous = versionParts(previousTag);
  const firstDifference = upstream.findIndex((part, i) => part !== previous[i]);
  if (
    firstDifference >= 0 &&
    upstream[firstDifference] > previous[firstDifference]
  ) {
    return upstream.join(".");
  }
  return [previous[0], previous[1], previous[2] + 1n].join(".");
}

function buildRelease(outputPath, commit, previousTag) {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("Build the Network release on an Apple Silicon Mac");
  }
  if (!outputPath || !/^[0-9a-f]{40}$/.test(commit ?? "")) {
    throw new Error(
      "Usage: node scripts/build-network-release.mjs <output-dir> <source-commit> [previous-tag]",
    );
  }
  const output = resolve(outputPath);
  const config = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  const key =
    process.env.TAURI_SIGNING_PRIVATE_KEY_PATH ??
    join(homedir(), ".config/ccswitch-network/signing/updater.key");
  if (
    readFileSync(`${key}.pub`, "utf8").trim() !== config.plugins.updater.pubkey
  ) {
    throw new Error("The local signing key must match the updater public key");
  }
  const version = nextNetworkVersion(config.version, previousTag);
  const tag = `v${version}+network.${commit.slice(0, 12)}`;
  const overrides = JSON.stringify({
    version,
    bundle: { createUpdaterArtifacts: true },
  });

  mkdirSync(output, { recursive: true });
  execFileSync(
    "pnpm",
    [
      "exec",
      "tauri",
      "build",
      "--ci",
      "--target",
      TARGET,
      "--bundles",
      "app",
      "--config",
      overrides,
      "--",
      "--locked",
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        APPLE_SIGNING_IDENTITY: "-",
        TAURI_SIGNING_PRIVATE_KEY: key,
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
          process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
      },
    },
  );

  const releaseDir = join(
    resolve(process.env.CARGO_TARGET_DIR ?? "src-tauri/target"),
    TARGET,
    "release",
  );
  const bundle = join(
    releaseDir,
    "bundle",
    "macos",
    `${config.productName}.app`,
  );
  const basename = `CC-Switch-Network-v${version}-macos-arm64`;
  const archive = `${basename}.app.tar.gz`;
  const zip = `${basename}.app.zip`;
  copyFileSync(`${bundle}.tar.gz`, join(output, archive));
  copyFileSync(`${bundle}.tar.gz.sig`, join(output, `${archive}.sig`));
  const standalone = join(output, `ccswitch-network-v${version}-macos-arm64`);
  copyFileSync(join(bundle, "Contents", "MacOS", "cc-switch"), standalone);
  execFileSync("codesign", ["--force", "--sign", "-", standalone]);
  execFileSync("ditto", [
    "-c",
    "-k",
    "--norsrc",
    "--noextattr",
    "--keepParent",
    bundle,
    join(output, zip),
  ]);

  const manifest = {
    version,
    platforms: {
      "darwin-aarch64": {
        url: `${REPOSITORY}/releases/download/${encodeURIComponent(tag)}/${archive}`,
        signature: readFileSync(join(output, `${archive}.sig`), "utf8").trim(),
      },
    },
  };
  if (!manifest.platforms["darwin-aarch64"].signature) {
    throw new Error("The updater archive has no signature");
  }
  writeFileSync(
    join(output, "latest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  console.log(`Built signed Network release ${tag}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  buildRelease(...process.argv.slice(2));
}

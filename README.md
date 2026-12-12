# CC Switch Network

CC Switch Network is an MIT-licensed desktop fork of [CC Switch](https://github.com/farion1231/cc-switch) for managing AI coding agents and their providers locally or over your LAN.

## Download for Apple Silicon

Download the app ZIP or standalone arm64 executable from [GitHub Releases](https://github.com/slxar/ccswitch_network/releases/latest). Both require macOS 12 or later.

Extract the ZIP and open `CC Switch Network.app`. The macOS builds use ad hoc signing and ship without Apple notarization. Each release lists SHA-256 hashes for its downloads.

## Network fork features

- Manage providers and settings from another device through a password-protected HTTPS interface on your LAN.
- Test provider connectivity or send a short request to a selected model. Open **Usage details** to see request counts, tokens, and estimated costs recorded for that provider.
- Open an account’s **⋯** menu in **Authorization Center** to test that login and view its available quota, reset times, credits, or balance.
- Close running agent instances from the provider tab after switching accounts or editing a provider.
- Redeem available Codex banked resets through the global proxy configured in CC Switch Network.

## Connect from another device

1. Open **Settings → Network → Remote access** on the managed machine.
2. Save a password of at least 12 characters. Select the machine's LAN IPv4 address and start remote access.
3. Open the displayed HTTPS address from the other device. Compare the self-signed certificate's SHA-256 fingerprint with the one shown in the app before signing in.

The web interface can read and change provider settings, including API keys. Stop remote access when you finish.

## Upstream syncs and releases

CC Switch Network follows the upstream `main` branch, including changes between upstream releases. Each successful sync publishes a Network release with verified macOS arm64 downloads. The release tag pins the exact Network commit used to build the artifacts, and the release notes identify the imported upstream commit.

**Settings → About** checks this fork’s GitHub Releases. The Apple Silicon app bundle can download, verify, and install signed updates and restart. Install the current app ZIP once if you’re switching from a build released before in-app updates were enabled. Standalone executables use the release download page.

Each published build gets an increasing version, even when the upstream version stays the same. The source version continues to track upstream.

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

# CC Switch Network

An MIT-licensed desktop fork of [CC Switch](https://github.com/farion1231/cc-switch). It adds a password-protected LAN provider editor, an action to close supported agents after provider changes, and Codex banked reset redemption through the configured global proxy.

## Run from source

Install Node.js and Rust using the versions in `.node-version` and `rust-toolchain.toml`. Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating system.

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

## Connect from another device

1. Open **Settings → Network → Remote access** on the managed machine.
2. Save a password of at least 12 characters. Select the machine's LAN IPv4 address and start remote access.
3. Open the displayed HTTPS address from the other device. Compare the self-signed certificate's SHA-256 fingerprint with the one shown in the app before signing in.

The editor can read and change provider settings, including API keys. Stop remote access when you finish.

## Gemini OAuth refresh

To let the app refresh a Gemini OAuth token, set `CC_SWITCH_GEMINI_OAUTH_CLIENT_ID` and `CC_SWITCH_GEMINI_OAUTH_CLIENT_SECRET` in the application environment. Use the OAuth client that issued the refresh token. You can also refresh the login from Gemini CLI.

## License

See [LICENSE](LICENSE) for the upstream MIT license and copyright notice.

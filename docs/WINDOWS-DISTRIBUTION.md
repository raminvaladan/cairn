# Cairn Code for Windows

Use the setup executable for a per-user installation. It creates desktop and Start menu shortcuts. Uninstall from Windows Settings to remove Cairn Code and its shortcuts. Cairn keeps its session history and settings in `%APPDATA%\Cairn`.

For the portable edition, put the portable executable in a writable folder and open it. It keeps its own session history and settings in `Cairn Code Data` next to the executable. Windows protects stored credentials for the Windows account that saved them. Enter your keys again after moving to a different computer or Windows account. Replace the portable executable manually to update it.

## Verify your download

Find the filename in `SHA256SUMS.txt` on the official download page. In PowerShell, open the download folder and run this command with your downloaded filename.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\Cairn-Code-Setup-0.1.0-x64.exe'
```

Compare the full hash. If it differs or you cannot confirm the download source, stop and discard the file.

## Windows SmartScreen

An unsigned installer may show a reputation warning. If you downloaded it from the official UpFork page and verified the full SHA-256, the warning may offer the following choices. The layout and button availability depend on Windows and your organisation's policy. [Microsoft's SmartScreen guidance](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

```text
 Windows protected your PC         Windows protected your PC
 ┌──────────────────────┐         ┌────────────────────────────┐
 │ More info            │    →    │ App    Cairn-Code-Setup…    │
 │          Don't run   │         │ Run anyway     Don't run   │
 └──────────────────────┘         └────────────────────────────┘
```

Open **More info** to check the filename. Use **Run anyway** only if the filename, source and hash match and Windows offers the button. If Windows or your administrator blocks the file, leave that policy in effect.

## Release artifacts

- `pnpm package` builds the two executables, their SHA-256 list, and a CycloneDX 1.6 inventory and licence notices in `resources/distribution`. Electron's Chromium notices ship beside the application executable.
- `CAIRN_SIGN=on` makes signing mandatory and reads the standard Electron Builder signing configuration. For NSIS automatic updates, supply `CAIRN_UPDATE_FEED` as the HTTPS release directory on UpFork and `CAIRN_UPDATE_PUBLISHER` as the certificate publisher. Unsigned builds keep automatic updating off. The packaging script creates files locally.
- On the update host, serve the setup executable and blockmap with byte ranges. Keep the previous release's blockmap available. Make all referenced files available before switching `latest.yml`. To emit local test metadata, package with `CAIRN_UPDATE_LOCAL=on`. That feed is loopback-only and automatic updating stays off in the resulting unsigned app. [Electron Builder v26 auto-update documentation](https://www.electron.build/v26/docs/features/auto-update/)
- To verify a release pair locally, run `node tests/distribution/delta-proof.mjs <old-setup.exe> <candidate-setup.exe>` with both blockmaps alongside the executables. It checks the reconstructed SHA-512 and repeats with a deliberately changed response from its local range server.
- The updater downloads in the background on a returning profile, verifies the manifest's installer checksum and the installed app's configured publisher, then asks to restart when no task is running. An invalid download leaves the installed version in place. To replace a faulty release that was already installed, package and sign the last known-good code with a new, higher version and verify it can read the affected release's data before serving it.
- Submit the final installer to Microsoft for malware analysis when the release owner authorizes it. Choose **Microsoft Defender SmartScreen** in the product menu and keep the resulting submission ID with the release evidence. [Microsoft file submission](https://www.microsoft.com/en-us/wdsi/filesubmission)

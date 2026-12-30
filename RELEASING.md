# Making a release

Pushing a version tag builds every package and creates a **draft** release on GitHub. Only people with write access to the repository can see it until you publish it.

1. Set the same version in `buildspec.json` and `package.json`, and merge that to `main`.
2. Tag the merged commit with the version, without a leading `v`, and push the tag:

   ```bash
   git tag 1.2.3 && git push origin 1.2.3
   ```

   To rehearse first, use a tag such as `1.2.3-rc1`. It goes through the same signing and notarization, and its draft is marked as a pre-release. The version in the two files stays `1.2.3`.
3. When the *Push* workflow finishes, open the draft on the releases page. Its notes say whether the macOS installer came out notarized, signed or unsigned.
4. Add what changed to the notes, then publish.

Publishing is what installed copies notice: their update check looks at GitHub's latest release, which leaves out drafts and pre-releases. They download the Windows `-installer.exe` or the macOS `.pkg` by name, so keep those file names.

If the tag doesn't match the version in the two files, the workflow stops before building. To redo a release, delete the draft and the tag, then tag again.

The `latest` release is separate. It is replaced on every push to `main` and is marked as a pre-release, so GitHub shows the newest numbered version as the latest one.

## Testing

GitHub's runners build the Windows and macOS packages but don't run them in OBS. The release notes say these two are untested. Change that text in `.github/scripts/release-notes` once someone has tested them.

## Signing on macOS

macOS signing needs a paid [Apple Developer Program](https://developer.apple.com/programs/) membership and these repository secrets (**Settings → Secrets and variables → Actions**):

| Secret | What it holds |
| --- | --- |
| `MACOS_SIGNING_APPLICATION_IDENTITY` | Full name of the *Developer ID Application* certificate, ending in the team ID in parentheses |
| `MACOS_SIGNING_INSTALLER_IDENTITY` | Full name of the *Developer ID Installer* certificate, in the same form |
| `MACOS_SIGNING_CERT` | Both certificates with their private keys, exported together from Keychain Access as one `.p12` file, then base64-encoded |
| `MACOS_SIGNING_CERT_PASSWORD` | The password chosen when exporting the `.p12` file |
| `MACOS_NOTARIZATION_USERNAME` | The Apple Account email used for notarization |
| `MACOS_NOTARIZATION_PASSWORD` | An app-specific password for that Apple Account, not its normal password |

Two more are read if present, and can be left out: `MACOS_KEYCHAIN_PASSWORD` (a random one is used) and `MACOS_SIGNING_PROVISIONING_PROFILE` (the plugin doesn't need one).

Without the first three, everything still builds and the installer is unsigned. Without the last two in the table, it is signed but not notarized, and macOS still blocks it. Pushes to `main` are signed but never notarized; only version tags are.

The bundled Node.js is signed again with the same certificate, because the entitlements it ships with include one that Apple's notary service refuses.

## Signing on Windows and Linux

Neither is set up. The Windows installer, the zip and the `studiohost.dll` in them are unsigned, so Windows may warn about the installer; the `node.exe` in them keeps its own signature from the OpenJS Foundation. The `.deb` is unsigned.

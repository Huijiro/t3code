# How desktop installs expose `t3` on PATH: research notes

Ticket: [Find how desktop installs expose t3 on PATH (#25)](https://github.com/Huijiro/t3code/issues/25), map [#10](https://github.com/Huijiro/t3code/issues/10), blocks [#31](https://github.com/Huijiro/t3code/issues/31).
Read at `0acde588be` (branch `prototype/tui-layout`), 2026-12-11. VS Code read at `microsoft/vscode@4d32d33a53` (main).

## Answer

- **No installer puts `t3` on PATH.** The dmg, the NSIS installer and the deb install only the app. The app itself does it at runtime, and already has an in-app **Install / Remove / Add to PATH** action. Nothing new is needed for `t3 tui` to be reachable from a desktop install.
- **How it works:** every start writes a launcher script to `<T3 home>/bin/t3` (`t3.cmd` on Windows). On a fresh install's first launch the app then installs the command: on macOS and Linux a symlink `~/.local/bin/t3` (or `~/bin/t3`) pointing at that launcher; on Windows `<T3 home>\bin` appended to the user `Path` in the registry. No admin rights on any platform.
- **Where the action lives:** Settings → About → **t3 command**, and the desktop step of the Welcome page. Not in the command palette or app menu.
- **There is no rpm build.** Linux releases are AppImage and deb only.
- **VS Code differs:** on macOS it symlinks `/usr/local/bin/code` and asks for admin rights through `osascript`; on Windows and Linux its installers put `code` on PATH (Inno Setup task, deb/rpm symlink into `/usr/bin`). In both apps the thing on PATH runs a shell wrapper that starts the Electron binary with `ELECTRON_RUN_AS_NODE=1`.

## Per install

| Install | Installer puts `t3` on PATH? | What the app does on first launch |
| --- | --- | --- |
| macOS `.app` / dmg | No. The dmg has the app and an `/Applications` link only. | Symlinks `~/.local/bin/t3` (or `~/bin/t3`) → `<T3 home>/bin/t3`. `~/.local/bin` is not on macOS's default PATH, so it usually ends at "not on your PATH yet"; **Add to PATH** appends a line to `~/.zshrc` (or fish config). macOS bash gets no automatic setup. |
| Windows NSIS (also WinGet, Scoop) | No. The NSIS include only adds a Start-menu shortcut and relaunch logic. | Adds `<T3 home>\bin` (holding `t3.cmd`) to `HKCU\Environment\Path` via PowerShell, keeps `REG_EXPAND_SZ`, broadcasts `WM_SETTINGCHANGE`. New terminals see it. |
| Linux AppImage | n/a (no installer) | Same symlink as macOS. The launcher mounts the AppImage itself each run, because mount points change. |
| Linux deb | No `t3`. electron-builder's deb ships the app as `t3code`; no `afterInstall` script is configured. | Same symlink as macOS. `~/.local/bin` is on PATH by default on most distros' bash; otherwise **Add to PATH** writes `~/.bashrc` / `~/.zshrc` / fish config. |
| Linux rpm | Not built. | n/a |
| AUR `t3code-bin` (repo-maintained) | No `t3`; installs `/usr/bin/t3code` and `/usr/bin/t3-code-desktop`. | Same symlink as AppImage/deb. |
| Nix | Install docs say `t3` is included (nixpkgs packaging; not in this repo, not checked). | Same runtime logic applies. |

Sources: dmg/linux/deb/nsis config in [`scripts/build-desktop-artifact.ts`](../scripts/build-desktop-artifact.ts) (`PLATFORM_CONFIG` ~L160, dmg ~L2952, linux `target: [AppImage, deb]` and `deb` ~L2970–3027, nsis ~L3030); [`apps/desktop/resources/installer.nsh`](../apps/desktop/resources/installer.nsh) (`customInstall`); [`packaging/aur/t3code-bin/PKGBUILD`](../packaging/aur/t3code-bin/PKGBUILD) `package()`; [`docs/user/install.md`](../docs/user/install.md) L50–68.

## How the app does it

### The launcher (`<T3 home>/bin/t3`)

[`apps/desktop/src/app/DesktopCliShim.ts`](../apps/desktop/src/app/DesktopCliShim.ts):

- `launcherPath` = `<baseDir>/bin/t3` (`t3.cmd` on Windows). `baseDir` is the T3 home (`resolveDesktopBaseDir`, [`DesktopEnvironment.ts`](../apps/desktop/src/app/DesktopEnvironment.ts) ~L160).
- `install` rewrites it when its content changes, so it follows the app when it moves or updates. It is run on every start: from [`DesktopApp.ts`](../apps/desktop/src/app/DesktopApp.ts) ~L348 when the local environment is off, and from [`DesktopBackendConfiguration.ts`](../apps/desktop/src/backend/DesktopBackendConfiguration.ts) ~L880 when the backend starts. It refuses to overwrite a file without its `MARKER` comment.
- It is a **wrapper, not a symlink to the binary**: it sets `ELECTRON_RUN_AS_NODE=1`, `T3CODE_HOME` (baked in, so `sudo t3` uses the same install) and `T3CODE_CLI_PATH`, then runs `<app executable> <app>/apps/server/dist/bin.mjs "$@"`. Three variants: `direct` (macOS, deb), `appimage` (mounts the image with `--appimage-mount`, falls back to `--appimage-extract` without FUSE, unmounts on exit), `windows` (a `.cmd`, handles codepage and `Program Files (x86)` quoting). If the app is gone it prints "T3 Code has moved or been removed" and exits 127.

So `t3 tui` will run through this launcher as long as the `tui` subcommand is in the server CLI bundle (`apps/server/dist/bin.mjs`).

### The command on PATH

[`apps/desktop/src/app/DesktopCliCommand.ts`](../apps/desktop/src/app/DesktopCliCommand.ts) — service `DesktopCliCommand` with `state`, `install`, `uninstall`, `addToPath`, `installOnFirstLaunch`:

- **macOS/Linux `install`** (L342–397): symlink `t3` → launcher in the first writable of `~/.local/bin`, `~/bin`, preferring one already on PATH; creates the folder if missing. Never `sudo`. An older link of its own (including in `/opt/homebrew/bin` or `/usr/local/bin` from older builds, L33–38) is updated in place and removed once a new one exists. Refuses if another `t3` comes first on PATH (`foreignFirstOnPath`).
- **Windows `install`** (L300–341): adds `<T3 home>\bin` to the user `Path` with the PowerShell script at L48–65 (`HKCU\Environment`, preserves `REG_EXPAND_SZ`, sends `WM_SETTINGCHANGE`). Marker files in the state dir record that the entry is the app's, so **Remove** only takes out what it added.
- **`addToPath`** (L424–446): when the link's folder is not on PATH, appends `# Added by T3 Code` + a line to the shell startup file chosen by `pathSetup` in [`packages/shared/src/shell.ts`](../packages/shared/src/shell.ts) L1503: `export PATH="$PATH:$HOME/.local/bin"` in `~/.zshrc` (or `$ZDOTDIR/.zshrc`) or `~/.bashrc` (not macOS bash), or `fish_add_path --append --path …` in fish's config. Appends to the end of PATH so it never shadows another `t3`.
- **`installOnFirstLaunch`** (L448–492): runs once (marker file), only on a fresh install (no launcher and no desktop settings yet), and skips if a `t3` it does not own sits in `~/.local/bin` or `~/bin`. On macOS/Linux it waits for the user's login-shell PATH and is skipped without it ([`DesktopApp.ts`](../apps/desktop/src/app/DesktopApp.ts) L333–345). Upgraded installs are left to Settings.
- **`uninstall`** removes only links/entries it owns and records the choice so first launch never re-adds it.
- Dev (unpackaged) builds report `supported: false`.

### UI

- IPC: `desktop:cli-command-install|uninstall|add-to-path` ([`ipc/channels.ts`](../apps/desktop/src/ipc/channels.ts) L37–39, [`ipc/methods/cliCommand.ts`](../apps/desktop/src/ipc/methods/cliCommand.ts), [`preload.ts`](../apps/desktop/src/preload.ts) L368–370).
- Web: [`CliCommandSettingsRow.tsx`](../apps/web/src/components/settings/CliCommandSettingsRow.tsx) (Settings, shown only with a desktop bridge, [`SettingsPanels.tsx`](../apps/web/src/components/settings/SettingsPanels.tsx) L487) and [`WelcomePage.tsx`](../apps/web/src/components/onboarding/WelcomePage.tsx) ~L2144, sharing `useDesktopCliCommand`. States shown: not installed, installed and on PATH, installed but folder not on PATH (offers **Add to PATH**), shadowed by another `t3`.
- User docs: [`docs/user/install.md`](../docs/user/install.md) L64–66 ("The `t3` command"), [`docs/user/welcome-page.md`](../docs/user/welcome-page.md) L25.

## Gaps worth knowing for `t3 tui`

None blocks reachability. Small things a TUI ticket might touch:

1. **No command palette entry** for Install/Remove `t3`. Adding one would reuse `useDesktopCliCommand`; desktop-only.
2. **macOS bash users** get no automatic PATH setup (`pathSetup` returns undefined); they have to add `~/.local/bin` themselves. Same for shells other than zsh, bash and fish.
3. **Existing installs** that predate the feature, or whose user removed the command, only get `t3` via Settings. A TUI announcement should point at Settings → About → t3 command.
4. **AppImage startup cost**: each `t3` run mounts the AppImage before the CLI starts. Measure `t3 tui` first-frame time through this path, not only via the npm/standalone CLI.

## VS Code's "Install 'code' command in PATH"

### macOS (the only platform with the in-app command)

- Actions `workbench.action.installCommandLine` ("Install '{0}' command in PATH") and `workbench.action.uninstallCommandLine`, category "Shell Command": [`src/vs/workbench/electron-browser/actions/installActions.ts`](https://github.com/microsoft/vscode/blob/4d32d33a53/src/vs/workbench/electron-browser/actions/installActions.ts). Registered only `if (isMacintosh)` in [`desktop.contribution.ts`](https://github.com/microsoft/vscode/blob/4d32d33a53/src/vs/workbench/electron-browser/desktop.contribution.ts) L65–68. On current main the install action is wrapped by `InstallShellScriptWithCopilotAction` in [`terminalInstallActions.ts`](https://github.com/microsoft/vscode/blob/4d32d33a53/src/vs/workbench/contrib/terminal/electron-browser/terminalInstallActions.ts), which can also install `copilot`.
- Implementation: `installShellCommand` in [`nativeHostMainService.ts`](https://github.com/microsoft/vscode/blob/4d32d33a53/src/vs/platform/native/electron-main/nativeHostMainService.ts) L649–740:
  - **Symlink**: `/usr/local/bin/<applicationName>` → `<appRoot>/bin/code` (`getShellCommandLink`, L729–739). Skips if the link already resolves there.
  - **Permissions**: it always shows a dialog ("will now prompt with 'osascript' for Administrator privileges"), then runs `osascript -e "do shell script \"mkdir -p /usr/local/bin && ln -sf '<target>' '<source>'\" with administrator privileges"` (L670–690). Uninstall tries a plain `unlink` and escalates the same way only on `EACCES` (L692–727).
  - **Target is a wrapper**: [`resources/darwin/bin/code.sh`](https://github.com/microsoft/vscode/blob/4d32d33a53/resources/darwin/bin/code.sh) resolves its own symlink back to the `.app`, then runs `ELECTRON_RUN_AS_NODE=1 "$CONTENTS/MacOS/<name>" "$CONTENTS/Resources/app/out/cli.js" "$@"`. Because the link targets a script inside the bundle, moving the app breaks the link (the user re-runs the command).

### Windows

- No in-app action. The Inno Setup installer [`build/win32/code.iss`](https://github.com/microsoft/vscode/blob/4d32d33a53/build/win32/code.iss) has an `addtopath` task (L91, on by default) that writes `{app}\bin` into `Path` as `expandsz` (L1310): `HKCU\Environment` for the user setup, `HKLM\…\Session Manager\Environment` for the system setup (L1297–1305). `{app}\bin` holds `code.cmd` and a `code` sh script (L112–113). It also registers an `App Paths` key so `code` works from Run/Explorer (L1313).

### Linux

- No in-app action. Packages create the link at install time as root:
  - deb [`resources/linux/debian/postinst.template`](https://github.com/microsoft/vscode/blob/4d32d33a53/resources/linux/debian/postinst.template) L8–10: `ln -s /usr/share/<name>/bin/<name> /usr/bin/<name>`.
  - rpm [`resources/linux/rpm/code.spec.template`](https://github.com/microsoft/vscode/blob/4d32d33a53/resources/linux/rpm/code.spec.template) L41: same link in `%install`.

### Compared with T3 Code

| | VS Code | T3 Code desktop |
| --- | --- | --- |
| macOS location | `/usr/local/bin/code` | `~/.local/bin/t3` (or `~/bin/t3`) |
| macOS permissions | admin via `osascript` | none; may need a shell startup line instead |
| Windows | installer task, `{app}\bin` on PATH | app at runtime, `<T3 home>\bin` on user PATH |
| Linux | deb/rpm postinst symlink into `/usr/bin` | app at runtime, user-level symlink; no installer step |
| On PATH | symlink → wrapper script inside the app | symlink → wrapper script in T3 home, regenerated each start |
| Automatic | Windows/Linux at install | first launch of a fresh install |

T3 Code's wrapper living outside the bundle is what lets it survive app moves and AppImage updates, and lets it point to the AppImage file rather than a mount path; VS Code's macOS link breaks when the app moves. The user-level location avoids the admin prompt at the cost of a PATH line on macOS.

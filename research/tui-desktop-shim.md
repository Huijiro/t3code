# TUI through the desktop `t3` shim: research notes

Ticket: [Measure the TUI through the desktop t3 shim (#26)](https://github.com/Huijiro/t3code/issues/26), map [#10](https://github.com/Huijiro/t3code/issues/10). Follows [Compare TUI packaging options (#13)](https://github.com/Huijiro/t3code/issues/13), notes on branch `research/tui-packaging`.
Spike measured: `apps/tui` at `b2682b2f63` (branch `t3/explore-vercel-tui-interface`), bundled the same way as #13. Node 26.7.0 (V8 14.6) vs Electron 44.10.1 run as Node (`ELECTRON_RUN_AS_NODE=1`, embeds Node 24.22.1, V8 15.2). Linux x64 (CachyOS), 12 cores, load average ~2, 2026-12-11.

## Summary

- **The desktop shim path is as fast as plain Node, and slightly faster.** First frame ~0.22 s on Electron-as-Node vs ~0.24 s on Node. Live thread data on screen at ~0.34 s vs ~0.38 s.
- **Memory is about the same.** Peak RSS ~160 MB on Electron-as-Node vs ~154 MB on Node with a connected server and about seven small threads. An empty Electron-as-Node process starts ~44 MB heavier (92 vs 48 MB), but the gap closes once the TUI is loaded.
- **No terminal quirks on Linux.** The shim `exec`s Electron, so the TUI keeps the PID, the pseudo-terminal, raw mode, the alternate screen, mouse reporting and Ctrl+C exactly as on Node. stdin/stdout TTY detection, `setRawMode`, and color depth report the same values on both.
- **Windows needs the same stdin fix the CLI already has.** Electron's Windows executable starts without stdin, so the shim sets `T3CODE_DESKTOP_CLI_LAUNCHER=1` and `binMain.ts` reopens `CONIN$` through `attachConsoleStdin()` ([apps/server/src/cli/consoleStdin.ts](../apps/server/src/cli/consoleStdin.ts)). A `t3 tui` entry must run that before tui touches `process.stdin`, or it gets no keys. Not tested here (Linux only).

For the docs: running the TUI from the desktop app's `t3` needs no "install Node" or "prefer the npm `t3`" advice for speed or memory.

## Results

Seven runs per runtime, alternated (node, electron, node, …), each against a fresh copy of the paired state folder. Medians, with ranges.

| | Node 26.7 (`node tui.mjs`) | Electron 44 as Node (via shim) |
| --- | --- | --- |
| First frame (`Loading connections…`) | **239 ms** (225–268) | **218 ms** (208–228) |
| Thread list drawn (sidebar row `Replay question · server`) | **376 ms** (358–414) | **338 ms** (308–345) |
| Selected thread's transcript drawn (`Run the question scenario`) | **408 ms** (384–441) | **362 ms** (333–372) |
| RSS at first frame | 137–138 MB | 137–139 MB |
| RSS when transcript drawn | 152–155 MB | 155–156 MB |
| Peak RSS (`VmHWM`, 5 s after transcript) | **154 MB** (154–155) | **160 MB** (158–161) |
| Child processes | 0 | 0 |

Pairing screen, no saved connection (same setup as #13), five runs each:

| | Node 26.7 | Electron 44 as Node |
| --- | --- | --- |
| First frame (`Paste a pairing URL`) | 246 ms (233–255) | 224 ms (216–253) |
| Peak RSS | 138–139 MB | 139–140 MB |

The Node pairing numbers match #13 (~0.25 s, ~138 MB), so the two sessions are comparable.

Empty process baseline (`-e` with a 300 ms timer, `process.memoryUsage().rss`): Node 48 MB, Electron-as-Node 92 MB.

What "live data" means here: the dev server holds about seven Replay fixture threads, the largest a few dozen feed entries. A user with hundreds of threads or long transcripts will see higher numbers on both runtimes; the comparison between runtimes is what this measures. The ~300 MB connected-state figure on the map came from the unbundled spike. Bundled, connected state peaks at ~155–160 MB.

## Method

- **Build**: the spike's `apps/tui/src/main.ts` bundled by rolldown 1.3.4 from the workspace into one minified ESM file (1.5 MB), `{ input, platform: "node" }`, `{ format: "esm", minify: true, codeSplitting: false }`, as in #13.
- **Shim**: a script with the same shape as `renderCliShim`'s `"direct"` target ([apps/desktop/src/app/DesktopCliShim.ts](../apps/desktop/src/app/DesktopCliShim.ts)): sets `T3CODE_CLI_PATH`, `T3CODE_HOME`, `ELECTRON_RUN_AS_NODE=1`, checks the executable, then `exec "$app" <entry> "$@"`, with the TUI bundle in place of `apps/server/dist/bin.mjs`. `$app` is the real Electron binary (`node_modules/.pnpm/electron@44.10.1…/dist/electron`), not `node_modules/.bin/electron`: that is a wrapper that runs Electron as a child, which would put a second process in the way and measure the wrong PID.
- **Server**: an isolated dev server on `127.0.0.1:13883` (loopback, already warm), with the TUI paired to it through a `T3_TUI_HOME` state folder (bearer connection). Each run used a fresh copy of that folder.
- **Harness**: a Python script forks the command on a 120×40 pseudo-terminal, reads its output, strips escape sequences, and records the time and `VmRSS` when each needle first appears. It samples `VmHWM` every ~10 ms, keeps reading for 5 s after the last needle, then SIGKILLs the PID it spawned. Times are from `fork` to the needle. Wall-clock on a desktop with other work running; treat as ±10–15%.
- **Quirk checks** (both runtimes, same harness style): terminal attributes after start (ICANON and ECHO off), alt-screen and mouse enable sequences in the output, typed text appearing in the composer, Ctrl+C exit code and alt-screen exit, and a run with stdin redirected from `/dev/null`.

## Quirks and observations

- **Raw mode and Ctrl+C**: identical. Both put the pty in raw mode, enter the alternate screen, enable mouse reporting, echo typed text in the composer, and exit with code 130 within ~20 ms of Ctrl+C, leaving the alternate screen.
- **TTY detection**: `process.stdin.isTTY`, `process.stdout.isTTY`, `typeof process.stdin.setRawMode` and `getColorDepth()` report the same on both. Electron-as-Node sets no extra `TERM`/`COLORTERM`.
- **stdin not a TTY** (`< /dev/null`): both draw the full UI and keep running with no way to quit except a signal. Same on both runtimes; a real `t3 tui` should refuse to start when stdin or stdout is not a TTY.
- **Electron runs an older Node** (24.22.1 vs 26.7.0 here). The bundle runs unchanged on 24. Anything the TUI ships has to stay within the Node version Electron embeds, which the server bundle already has to do.
- **AppImage**: the shim mounts the image first (`--appimage-mount` in its own session), then runs `"$root/<exe>" "$root/resources/app.asar/apps/server/dist/bin.mjs"` in the foreground, so the TUI would keep the caller's terminal. The mount adds start-up time that was not measured here (the dev checkout has no AppImage).
- **Windows**: see Summary. The console stdin fix is in `binMain.ts`'s CLI path, not in the shim; a TUI entry point outside that path must call it too.

## Not measured

- Windows and macOS, and the AppImage mount overhead.
- The packaged `app.asar` read path (here the bundle was a plain file).
- A `t3 tui` subcommand routed through `apps/server/dist/bin.mjs`. Its cost on top of these numbers depends on whether it is fast-pathed in `binMain.ts`; see #13.
- Large workspaces (many threads, long transcripts).

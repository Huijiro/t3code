# TUI packaging options: research notes

Ticket: [Compare TUI packaging options (#13)](https://github.com/Huijiro/t3code/issues/13), map [#10](https://github.com/Huijiro/t3code/issues/10).
Spike measured: `apps/tui` at `c4395e772f` (branch `t3/explore-vercel-tui-interface`), tui 0.4.1, Effect 4.2.0, Node 26.7.0, Linux x64 (CachyOS), 2026-12-11.
This file gives facts for the decision. It does not make it.

## Summary

- **Most of the spike's ~280 MB and ~1.1 s comes from running it unbundled**, not from tui or the Node runtime. Node type-strips and loads 991 modules (343 `.ts`) at start. The same code bundled into one file draws its first frame in ~0.25 s at ~138 MB. Built as a Node single executable (SEA), it takes ~0.23 s and ~138 MB (~0.2 s and ~122 MB with SEA code cache).
- **tui itself is cheap**: a hello-world tui app on Node draws in ~70 ms at ~68 MB, and compiled by scriptc it draws in 2 ms at 3 MB from a 1.5 MB binary.
- **scriptc cannot compile the spike today.** Effect, unified/micromark and gt-i18n fall outside its native subset and run as "Node islands" (an embedded libnode, ~80 MB added to the binary, no Windows pack). Coverage finds blockers in `packages/client-runtime` (155 `msg` tagged templates, ~19 generic or Effect-typed function values). A minimal Effect + tui program does build and run as an island (82 MB binary, ~55 ms, 56 MB RSS), but crashes as soon as an `Effect.gen` generator crosses into the island (SC1071). `Effect.gen` is used throughout client-runtime.
- **A `t3 tui` subcommand ships with no new release machinery**: the desktop app's `t3` shim, the npm `t3` launcher and the standalone CLI archives all run the same CLI. The TUI and the local server are then the same version. The cost: a new dependency tree (client-runtime, tui, markdown) in the server's CLI bundle, and the TUI's release pace tied to the server's.
- **Version skew with remote servers is the same for every option.** client-runtime requires an exact `ORCHESTRATION_PROTOCOL_VERSION` match (now `2`) and can ask an outdated host to self-update. Only a separate package adds skew against the *local* server.

## Measurements

### Method

- First frame: a Python harness ([ttff.py](#harness)) forks the program on a 120×40 pseudo-terminal, reads its output, strips CSI escape sequences, and stops the clock when a known string appears. It reads `VmRSS`/`VmHWM` from `/proc/<pid>/status` at that moment and again 3 s later, then SIGKILLs the PID it spawned.
- No server is involved. `T3_TUI_HOME` points to an empty directory in the scratchpad, so the spike finds no connections and draws the pairing screen. The needle is `"Paste a pairing URL"`. Connected-state memory (the ~300 MB on the map) was not measured.
- 3 to 5 runs each. The first run is usually slower (cold disk cache) and is left out of the typical value. Numbers are wall-clock on a desktop machine with other work running, so treat them as ±20%.
- Heap breakdown: `--expose-gc --import` a hook that calls `gc()` after 3 s and prints `process.memoryUsage()`.
- Module count: a `module.registerHooks` `load` hook counting URLs.

### Results

| Build | First frame | RSS at first frame | Artifact size |
| --- | --- | --- | --- |
| `node` with no script (baseline) | – | 49 MB | – |
| tui hello world, Node | ~70 ms | 68 MB | – |
| tui hello world, scriptc native | 2 ms | 3 MB | 1.5 MB |
| Effect + tui hello world, scriptc with Node island | ~55 ms | 56 MB | 82 MB |
| **Spike as run today** (`node apps/tui/src/main.ts`) | **~1.1 s** | **~280 MB** | – |
| Spike, same, with `NODE_COMPILE_CACHE` | ~1.2 s | ~288 MB | – |
| Spike bundled by rolldown into one minified ESM file | ~0.25 s | ~138 MB | 1.5 MB JS |
| Spike bundle with `charset: "ascii"` (as the server packs) | ~0.27 s | ~138 MB | 1.5 MB JS |
| Spike bundle as Node SEA (`node --build-sea`) | ~0.23 s | ~138 MB | 149 MB |
| Spike bundle as Node SEA with `useCodeCache` | ~0.2 s | ~122 MB | 149 MB |
| Spike, scriptc | does not build (see below) | – | – |
| Shipped `t3` 0.1.15 SEA, `t3 --version` (fast path) | 35 ms to exit | 59 MB | 163 MB + 157 MB `node_modules` + 155 MB `client/` |
| Shipped `t3` 0.1.15 SEA, `t3 --help` (full CLI graph) | ~290 ms to exit | ~143 MB | same |

Heap after GC, 3 s in, pairing screen:

| Build | RSS | heapTotal | heapUsed |
| --- | --- | --- | --- |
| Spike from source | 278 MB | 162 MB | 58 MB |
| Spike bundled | 138 MB | 27 MB | 23 MB |

The source run's heap holds ~100 MB of garbage-heavy reservation from loading and type-stripping 991 modules. Modules loaded by the source run, top packages: effect 376, client-runtime 149, contracts 88, shared 63, mdast-util-to-markdown 50, tui 48, micromark-core-commonmark 23.

The `t3 --version` and `t3 --help` runs used the installed runtime at `~/.t3/runtime/versions/0.1.15/t3` with `T3CODE_HOME` set to an empty scratch directory.

## Option 1: `t3 tui` subcommand of the server CLI

How it would ship:

- The `t3` npm package is a small launcher ([scripts/npm-launcher/t3.mjs](../scripts/npm-launcher/t3.mjs)). It downloads the platform's standalone CLI archive from the GitHub release, checks it against `SHA256SUMS`, and runs `~/.t3/runtime/versions/<version>/t3`. The archive is a Node SEA plus `node_modules/` for native packages and the web `client/` ([scripts/build-cli-archive.ts](../scripts/build-cli-archive.ts), `apps/server/scripts/cli.ts build-exe`).
- The desktop app writes a `t3` shim that runs its bundled `apps/server/dist/bin.mjs` with `ELECTRON_RUN_AS_NODE=1` ([apps/desktop/src/app/DesktopCliShim.ts](../apps/desktop/src/app/DesktopCliShim.ts)).
- So a subcommand reaches npm, archive (`install.sh`) and desktop users with no new release assets.

Startup and memory:

- `binMain.ts` already has fast paths that dispatch on `process.argv[2]` before loading the full CLI graph (`--version`, `acp-mcp-bridge`, workers) ([apps/server/src/binMain.ts](../apps/server/src/binMain.ts)). Routed the same way, `t3 tui` would cost about the "bundle as SEA" row: ~0.23 s, ~138 MB. Routed through the full `effect/cli` command tree, add the ~290 ms / ~143 MB that `t3 --help` costs today.
- The SEA can't use V8 code cache: the server's pack config notes "Node SEA useCodeCache breaks import(), which the server needs" ([apps/server/vite.config.ts](../apps/server/vite.config.ts)). The ~122 MB code-cache row does not apply.
- On the desktop shim path the runtime is Electron-as-Node, not measured here.

Costs:

- `apps/server` does not depend on `@t3tools/client-runtime` today. It would gain client-runtime, `tui`, and the markdown stack (unified/micromark, already reached through client-runtime) as dependencies, in a lazily imported chunk.
- The SEA check rejects any import of an external package left in the bundle (`findEsmImportsOfExternalPackages`). tui 0.4.1 is pure JS with no native addons, so it would bundle in.
- The server bin is also the background service; the TUI would be one more mode of that binary. `deferredImports.test.ts` guards that the plain CLI paths don't load heavy modules, and a `tui` chunk would need the same.

Version skew:

- Local: none. The TUI and the server are one binary, one version.
- Caveat: `t3` on PATH and a running background service can differ, since foreground CLI processes do not self-update and service updates replace only the server child ([docs/internals/07_server-updates.md](../docs/internals/07_server-updates.md)). This is the same skew the existing `t3 thread` and `t3 project` commands already have.
- The TUI's release pace is the server's (nightlies every 30 min when there are new commits; [docs/operations/03_release.md](../docs/operations/03_release.md)).

## Option 2: separate package or binary

- `@t3tools/client-runtime` and `@t3tools/contracts` are `"private": true`, so a published package must bundle them. One bundled file is what made the spike fast (row "bundled": ~0.25 s, ~138 MB, 1.5 MB JS).
- **As a plain npm package** (`node` + bundled ESM), users need a Node install. The `t3` launcher only needs Node `>=20.11`. The spike runs on Node 26; the bundle's actual minimum Node version was not tested.
- **As its own SEA** (149 MB on Linux x64, measured): it needs its own release assets, `SHA256SUMS` entries, signing and notarization on macOS (as `build-cli-archive.ts` does for `t3`), and its own launcher or install path. The release order rule ("archives → npm launcher → web") would gain a step.
- Desktop: needs a second shim or a bundled copy; nothing ships it today.
- Version skew against the local server becomes possible. It is handled the same way as for a remote server (below).

## Option 3: native executable built with scriptc

Facts about scriptc (npm `scriptc` 0.5.2, repo vercel-labs/scriptc, docs scriptc.dev):

- The README calls it experimental. Versions so far: 0.4.11 (2026-11-10) to 0.5.2 (2026-12-08), about one release every 3 days.
- Native compiler packages exist for darwin x64/arm64, linux x64/arm64 (gnu and musl), and win32 x64. There is no win32 arm64 package, and T3 ships win32-arm64 CLI archives.
- Building needs a system linker (clang here). The postinstall script that places the native compiler is blocked by pnpm/npm build-script policies by default and must be approved.
- tui is built for scriptc: its `package.json` has a `"scriptc"` export condition pointing at TypeScript sources in `tui/scriptc/`.

What I tried:

1. **tui hello world**: builds in ~3 s. 1.5 MB binary, 2 ms to first frame, 3 MB RSS.
2. **Effect alone** fails without a libnode pack: `SC8005 ... uses the island module 'effect/Effect', which runs in Node.js`. Reasons (`--explain-island=effect`): `Object.setPrototypeOf`, `new Proxy()`, `Object.defineProperties`, writes to class prototypes and `globalThis` (class "object-model"), plus a bigint gap in `Duration.js`.
3. **With `@scriptc/libnode-linux-x64-gnu@0.5.2`** (126 MB unpacked; embeds Node 24.22.1, glibc ≥ 2.28): `Effect.gen` builds an 81 MB binary that fails at run time with `property reflection on a native generator through an untyped value is not supported yet [SC1071]`. The same program written with `Effect.map` runs. Effect + tui with `Effect.map` runs: 82 MB, ~55 ms, 56 MB RSS.
4. libnode packs exist for linux x64/arm64 gnu and darwin x64/arm64. `npm view` finds none for win32 or musl.
5. **The spike**:
   - Pointed at `apps/tui/src/main.ts` directly, scriptc stops with 175 type errors, all inside `tui/scriptc/*.ts`. They come from the repo's strict flags (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` in `tsconfig.base.json`) being applied to tui's TypeScript sources.
   - Through a scratch entry file with a plain `strict` tsconfig, `scriptc coverage --coverage reached` finishes in 5 min: 22,638 statements reached, 96% compile statically.
     - Node islands: effect, unified, vfile-message, @generaltranslation/icu and /api, and most of micromark/mdast as "gap" islands.
     - Blockers in first-party code: 155 SC1090 tagged templates (gt-i18n `msg\`…\``), ~13 SC2001 function values typed with Effect `Return<…>` or Schema tuples in client-runtime (relay JWT, DPoP, connection supervisor), 4 SC2005 generic function values, and tui's own `SplitSizes` in `frame.ts`.
     - Also 158 "differs from Node" sites (object copies at layout conversions), 3,463 checked conversions that trust unverified types, and 446 statements "deferred to runtime" that throw if executed (micromark `effects.*` method calls).
   - `scriptc build` on the spike did not finish. It ran for several minutes at about 2.7 GB RSS and was killed when the research session ended, so there is no result. The coverage run above already lists blockers that a finished build would hit (SC1071 on `Effect.gen` at run time, SC1090 on the `msg` templates), so the outcome would not change the conclusion.

What this means for size and speed:

- Any build that keeps Effect pulls in libnode: the binary is about 80 MB plus the program, and memory starts at about 56 MB before client state. The 2 ms / 3 MB result applies only to tui code with no Effect.
- To run client-runtime natively it would have to avoid `Effect.gen` across the island boundary, the `msg` tagged templates, and Effect-typed function values. That means rewriting the shared client layer, which web and mobile also use.

## Version skew and updates (applies to every option)

- Every client sends `ORCHESTRATION_PROTOCOL_VERSION` (currently `2`, [packages/contracts/src/environment.ts](../packages/contracts/src/environment.ts)). client-runtime blocks the connection unless the server's version matches exactly. If the server is older it says "This client requires a newer server" and offers a server update when the host can self-update ([packages/client-runtime/src/connection/compatibility.ts](../packages/client-runtime/src/connection/compatibility.ts)).
- `outdatedHostUpdate.ts` asks the outdated host to self-update to a target version given by the client, then waits for its `ready` event with that `serverVersion` ([packages/client-runtime/src/connection/outdatedHostUpdate.ts](../packages/client-runtime/src/connection/outdatedHostUpdate.ts)). A TUI that reuses client-runtime gets this for free in any packaging, if it supplies its own version.
- The client-side update flow for the TUI itself has no existing equivalent. Desktop uses the Electron updater; the npm launcher pins exact versions (`t3@<version>`). With a subcommand, the TUI updates whenever `t3` does. A separate package needs its own update path.
- Release-order rule: "Never publish clients before the archives and npm launcher exist" ([docs/operations/03_release.md](../docs/operations/03_release.md)). A separately released TUI is a client under this rule.

## Comparison

| | `t3 tui` subcommand | Separate package / SEA | scriptc native |
| --- | --- | --- | --- |
| First frame (no server) | ~0.23 s if fast-pathed like `--version`; ~0.5 s through the full CLI tree (estimate: 0.29 s + 0.23 s) | ~0.25 s (bundled on Node) / ~0.23 s (SEA) | not buildable today; island floor ~55 ms |
| RSS at first frame | ~138 MB fast-pathed (estimate from the SEA build) | ~138 MB (~122 MB with SEA code cache) | island floor 56 MB + client state |
| Feasibility | No code blockers. Adds client-runtime + tui to the server bundle | No code blockers. New release and signing pipeline | Blocked: Effect generators across the island (SC1071), 155 tagged templates, Effect-typed function values. No win32 libnode, no win32-arm64 compiler |
| Shipping | Free on npm `t3`, CLI archives, desktop shim | New assets, launcher or shim, macOS notarization, desktop bundling | Same as separate, plus ~80 MB libnode per binary, pinned to libnode's Node 24.22.1 |
| Version skew vs local server | None (same binary). PATH `t3` vs service can differ, as for `t3 thread` | Possible; handled by protocol gate + host self-update | Same as separate |
| Release pace | Tied to server (nightly) | Independent | Independent, and also tied to scriptc's pace (pre-1.0, ~every 3 days) |

## Open questions the measurements leave

- Connected-state memory (the ~300 MB on the map) for a bundled build: not measured, because it needs a running server.
- Electron-as-Node startup for the desktop `t3` shim path: not measured.
- How much of the bundled ~138 MB is Effect + client-runtime versus markdown: not broken down.
- Bundle size added to `t3`'s CLI chunk set: the standalone bundle is 1.5 MB minified, but it shares Effect and contracts with the server, so the real increase is smaller. Not measured.

## Harness

`ttff.py`, run as `python3 -I ttff.py "<needle>" <cwd> -- <command…>`:

```python
import os, pty, sys, time, select, signal, fcntl, termios, struct, re
needle = sys.argv[1].encode(); cwd = sys.argv[2]; cmd = sys.argv[sys.argv.index('--')+1:]
t0 = time.monotonic()
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
    os.execvp(cmd[0], cmd)
def rss(p):
    d = dict(l.split(':', 1) for l in open(f'/proc/{p}/status'))
    return int(d['VmRSS'].split()[0]) // 1024, int(d['VmHWM'].split()[0]) // 1024
buf = b''; hit = None
while time.monotonic() - t0 < 30:
    r, _, _ = select.select([fd], [], [], 0.05)
    if r:
        buf += os.read(fd, 65536)
        if needle in re.sub(rb'\x1b\[[0-9;?]*[A-Za-z]', b'', buf):
            hit = time.monotonic() - t0; at_hit = rss(pid); break
# drain 3 s, sample again, kill the PID we spawned
end = time.monotonic() + 3
while time.monotonic() < end:
    r, _, _ = select.select([fd], [], [], 0.05)
    if r: os.read(fd, 65536)
settled = rss(pid); os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)
print(f'first_frame_ms={hit*1000:.0f} rss_at_frame_MB={at_hit[0]} rss_3s_MB={settled[0]} peak_MB={settled[1]}')
```

Bundle: rolldown 1.3.4 from the workspace, `{ input: "apps/tui/src/main.ts", platform: "node", output: { format: "esm", minify: true, codeSplitting: false } }`. SEA: `node --build-sea` with `{ "main": "tui.mjs", "mainFormat": "module", "useCodeCache": false|true }`. scriptc: `npm install scriptc@0.5.2 @scriptc/libnode-linux-x64-gnu@0.5.2` into an empty directory, `node node_modules/scriptc/scripts/install-native.mjs`, `SCRIPTC_LIBNODE=<pack dir>`.

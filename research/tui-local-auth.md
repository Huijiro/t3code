# Research: connecting the TUI to a local server without pairing

Ticket: https://github.com/Huijiro/t3code/issues/12 (map: https://github.com/Huijiro/t3code/issues/10)
Source: this repo at `c4395e772f` (branch `t3/explore-vercel-tui-interface`). All citations are `path:line` at that commit.

## Answer

Yes, it can skip the manual step. The TUI runs as the same OS user as the server, and SECURITY.md lists that user as already trusted ("An attacker already running code as the same OS user", `SECURITY.md:127-132`). So the TUI can mint its own one-time pairing credential through the `t3` CLI and redeem it right away through the pairing flow the spike already uses. The user never sees a URL.

**Recommended:** run `t3 pair` (it needs a machine-readable output flag first), then call `registerPairing` on the result. After that the TUI only needs `server-runtime.json` and the environment descriptor to find and check the server, and that discovery logic already exists in `t3 pair`.

Pairing only happens on first launch. `registerPairing` stores the resulting credential in the TUI's own catalog (`apps/tui/src/storage.ts:35-40`, `packages/client-runtime/src/connection/onboarding.ts:238-245`). After that, reconnecting needs no step at all. Self-minting only removes the first run and the re-pair after a revocation or expiry.

## How the existing local clients authenticate

| Client | How it gets a session | Can the TUI reuse it? |
| --- | --- | --- |
| Desktop app | Electron generates a random 32-byte bootstrap secret in memory (`apps/desktop/src/backend/DesktopBackendConfiguration.ts:805-816`). It hands the secret to the backend over a bootstrap file descriptor (`apps/server/src/cli/config.ts:310-313`, `392-393`). Each 12-hour window gets an HMAC token derived from that secret (`packages/shared/src/desktopBootstrapToken.ts:5-37`), which the server accepts as an administrative `desktop-bootstrap` grant (`apps/server/src/auth/PairingGrantStore.ts:404-427`, `534-545`). The renderer exchanges it for a bearer token (`apps/desktop/src/backend/DesktopLocalEnvironmentAuth.ts:94-117`). | **No.** The secret is never written to disk, so no other process can read it, and the design means it should stay that way. |
| Web app served by the desktop | `window.desktopBridge.getLocalEnvironmentBootstraps()` returns the bootstrap token (`apps/web/src/environments/primary/auth.ts:171-178`), and `PrimaryEnvironmentAuth.bearerToken` supplies it to client-runtime (`apps/web/src/connection/platform.ts:445-456`). | No. The Electron IPC bridge does the work. |
| Locally served web (`t3 serve`) | Browser session cookie after a one-time pairing link. The server advertises `bootstrapMethods: ["one-time-token"]` for `loopback-browser` (`apps/server/src/auth/EnvironmentAuthPolicy.ts:22-40`). | It is the same mechanism the TUI uses now. |
| `t3` CLI (`t3 thread`, `t3 config`, access changes) | The CLI opens the server's SQLite database itself and writes a short-lived session into it (`EnvironmentAuth.issueSession`, TTL 2 minutes, revoked when the command exits), then calls the running server at `server-runtime.json`'s `origin` (`apps/server/src/cli/runningServer.ts:43-61`, `91-128`; `apps/server/src/cli/thread.ts:268-285` does the same with an MCP-client session). | **Yes, as a pattern.** This is the existing precedent for "same OS user, so mint locally". |

Every way in starts with a credential. No route lets a loopback connection in without one. SECURITY.md treats "No credential → session" as a real finding (`SECURITY.md:44-45`), and "anyone who reaches the port" may only read the descriptor and pair (`SECURITY.md:28`). Another OS account on the same machine can reach loopback too.

## Viable approaches

### A. Run `t3 pair`, then `registerPairing` (recommended)

The TUI runs the `t3` CLI and uses the credential it prints in the URL it already passes to `ConnectionOnboarding.registerPairing({ pairingUrl })` (`apps/tui/src/state.ts:106-111`).

- `t3 pair` already does everything this needs. It finds a live server (see Discovery below). It refuses to mint for a server running a different orchestration protocol *before* it opens that server's database (`apps/server/src/cli/pair.ts:549-563`). It builds the URL from `devUrl` for dev servers (`pair.ts:173-181`), and it supports `--base-dir`, `--label`, `--scopes` and `--ttl` (`pair.ts:530-537`).
- Pairing makes a normal client session: 30-day default TTL (`apps/server/src/auth/SessionStore.ts:492`), listed under Sharing & access, and revocable. The session carries the TUI's own presentation metadata (`surface: "cli"`, `apps/tui/src/runtime.ts:83-91`), not `deviceType: "bot"`.
- `--label "T3 Code TUI"` and the default standard scopes are enough. Nothing the TUI does needs `relay:configure`.
- **Gap:** `t3 pair` only prints human-readable text: a QR code, then `Pairing URL: …` and `Token: …` (`pair.ts:214-233`). The TUI would have to parse that text. A small `--json` (or `--url-only`) flag on `t3 pair` would fix it. That is a product change, worth its own ticket.
- **Cost:** the TUI depends on a `t3` binary on `PATH` that matches the server's protocol. `t3 pair` reports a mismatch clearly. A desktop-only install might not have a `t3` on `PATH`, so check `resolveHostCliCommand` (`apps/server/src/cli/invocation.ts`) and the desktop's CLI shim when packaging is decided.

### B. `t3 auth pairing create --json` or `t3 auth session issue --token-only`

These already output machine-readable results (`apps/server/src/cli/auth.ts:103-134`, `293-326`). `session issue` returns a bearer token, which the TUI would feed in through `PrimaryEnvironmentAuth.bearerToken` or a `BearerConnectionRegistration` (`packages/client-runtime/src/connection/catalog.ts:102-109`). Client-runtime checks the descriptor's `environmentId` before it sends the token (`packages/client-runtime/src/authorization/service.ts:259-269`).

- **Hazard, and why this is not the default:** both commands resolve their state directory by the generic CLI rules (`resolveCliAuthConfig`, `apps/server/src/cli/config.ts:569-600`) and open the database through `EnvironmentAuth.layerRuntime` (`auth.ts:34-54`). They do **not** check that a server is running, and they do not check the protocol version. They also ignore the linked-worktree `.t3` that `t3 pair` prefers. The comment in `pair.ts:281-284` says what can go wrong: a mismatched CLI "could migrate the live install with unreleased schema".
- `session issue` also labels the client `deviceType: "bot"` (`apps/server/src/auth/EnvironmentAuth.ts:1419-1429`) and defaults to 30 days.
- Use these only with an explicit `--base-dir` after the TUI itself has found the target. Even then, A is safer.

### C. Mint inside the TUI process (import `EnvironmentAuth.layerRuntime`)

This is what `t3 pair` does internally (`pair.ts:481-500`), with no subprocess.

- It ties the TUI to the server package and its SQLite migrations, and it opens the server database read-write from the TUI. That is the same migration hazard as B, built into every TUI version.
- It is only reasonable if the TUI ships *inside* the server package as a `t3 tui` subcommand, so its code and migrations always match the `t3` it was installed with. Even then a desktop app's bundled server can be a different version from the npm `t3`, so keep the protocol check from `pair.ts:549-563`. This depends on the packaging decision (map: "Packaging").

### D. Dev only: `T3CODE_DEV_AUTH_TOKEN`

A web dev server (`mode: web` with `devUrl`) accepts a fixed administrative token from `.env` (`apps/server/src/auth/ReusableDevAuth.ts:14-33`, `docs/internals/04_environment-auth.md` "Reusable dev credential"). It is handy for testing the TUI against `vp run dev`, but desktop and non-dev servers ignore it (`SECURITY.md:106-107`). It cannot be how the product works.

### Rejected

- **Reusing the desktop bootstrap secret.** It only exists in memory and on a file descriptor (see table). Desktop sessions are also designed to never self-renew so that revoking them works (`docs/internals/04_environment-auth.md` "DPoP binding").
- **Trusting loopback, or `unsafe-no-auth`.** Other OS accounts can reach loopback, so this hits SECURITY.md finding 1. Any managed policy file also rules out `unsafe-no-auth` (`apps/server/src/policy/managedLimits.ts:61-68`).
- **A Unix socket with peer-credential checks.** It would be a real "same user only" transport, but it is a new server transport that would have to cover every route and the WebSocket. Far too much for this goal.

## Discovery: finding the right local server

`t3 pair` already solves this (`apps/server/src/cli/pair.ts:272-332`), and the TUI should mirror it or just call it:

1. **Base directories, in order:** `--base-dir` if given; else the linked worktree's own `.t3` when the current directory is inside one (`packages/shared/src/devHome.ts`, `resolveWorktreeT3Home`); else `T3CODE_HOME`, else `~/.t3`.
2. **Variants:** `<base>/userdata` and `<base>/dev`. `dev` is used only when the server was started with a dev URL and no explicit base dir (`apps/server/src/config.ts:147-156`).
3. **Record:** `<stateDir>/server-runtime.json` holds `pid`, `host`, `port`, `origin`, the optional `devUrl`, `serverVersion` and `ownerId` (`apps/server/src/serverRuntimeState.ts:12-35`). The desktop app writes the same file into `~/.t3/userdata` (`apps/desktop/src/backend/DesktopHomeOwner.ts:21`, `94`).
4. **Liveness:** skip the record if its `pid` is dead, because the port may now belong to someone else (`serverRuntimeState.ts:196-207`, `pair.ts:309-312`). Then probe `GET /.well-known/t3/environment` and require a valid `ExecutionEnvironmentDescriptor` (`pair.ts:240-263`, `313-316`).
5. **URL to use:** `devUrl` for dev servers, because dev is single-origin and Vite proxies `/ws` (`serverRuntimeState.ts:20-21`, AGENTS.md "Baking in origins"). Otherwise use `origin`, which is `http://127.0.0.1:<port>` when the server listens on a wildcard host (`serverRuntimeState.ts:55-62`).

**Several servers at once:** each state directory holds at most one live server, because of the ownership lock (`apps/server/src/serverOwnership.ts`; `apps/server/src/cli/config.ts:350-371` refuses to start a second one). The desktop app and `t3 serve` share `~/.t3/userdata`, so they never run at the same time. Dev servers live in their worktree's `.t3`. "Which server" therefore means "which base directory". The TUI should take `--base-dir`, default to the same precedence as `t3 pair`, and say which server it picked (its label and origin). The descriptor's `environmentId` then pins the identity, so a later port reuse cannot get the token (client-runtime checks `expectedEnvironmentId`, `authorization/service.ts:259-269`).

## Security constraints any approach must keep

- **Mint only for a live, verified server.** Check the pid and the descriptor before opening a database or sending a token (`serverRuntimeState.ts:196-200`; SECURITY.md finding 6: "A token sent to an address that has not answered as the expected environment").
- **Never mint into a database with the wrong schema.** Do the protocol check first (`pair.ts:549-552`). In a linked worktree, never fall back to `~/.t3` (`pair.ts:281-284`).
- **Keep tokens out of argv, logs and socket URLs.** Read the CLI's stdout, not command-line flags. client-runtime already uses short-lived WebSocket tickets for bearer clients (`docs/internals/04_environment-auth.md` "WebSocket tickets").
- **Store tokens owner-only.** The TUI's store is `$XDG_STATE_HOME/t3code-tui` (`apps/tui/src/storage.ts:35-40`). It should be mode 0700 like the server's state directory (`apps/server/src/config.ts:213`). Check this when the storage is finalized.
- **Respect managed policy.** A policy that allows only the `desktop` client resolves to `desktop-managed-local` (`managedLimits.ts:48-52`). Policy decides whether the server may *run* under an auth policy, not which session methods it accepts. The server advertises `bootstrapMethods: ["desktop-bootstrap"]` under that policy (`EnvironmentAuthPolicy.ts:35-40`), but I found no code that refuses a one-time token there. Confirm that A works against a desktop-only server, and that the intent is not to block it, before relying on it.
- **Make it revocable and visible.** A self-minted session must show up in Sharing & access like any paired device. A and B both do this, because both go through the normal `SessionStore`.

## Surprises and possible new tickets

1. **`t3 pair` has no machine-readable output.** Adding `--json` (URL, token, expiry, environmentId) is the smallest change that unlocks approach A cleanly. It is a small CLI ticket.
2. **`t3 auth pairing create` and `t3 auth session issue` skip the live-server and protocol checks** that `t3 pair` has, and they ignore the worktree `.t3` preference. A mismatched CLI could migrate a live database. That is upstream-relevant, separate from the TUI.
3. **Desktop-only installs may not have `t3` on `PATH`.** Approach A's dependency ties into the packaging research (`t3 tui` subcommand vs separate package).
4. **`desktop-managed-local` advertises only `desktop-bootstrap`, but no code enforces it.** Worth confirming the intent before the spec relies on one-time tokens against a desktop-only policy.

import * as Duration from "effect/Duration";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Command, Flag, GlobalFlag } from "effect/cli";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeOS from "node:os";

import { SERVER_EXIT_CODE_STATE_DIR_OWNED } from "@t3tools/contracts";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { authLocationFlags, resolveCliAuthConfig } from "./config.ts";

// A clean exit revokes the session; the TTL bounds one that never gets to.
const SESSION_TTL = Duration.hours(24);

class TuiNeedsTerminalError extends Schema.TaggedError<TuiNeedsTerminalError>()(
  "TuiNeedsTerminalError",
  {},
) {
  override get message(): string {
    return "`t3 tui` needs an interactive terminal.";
  }
}

class TuiExitError extends Schema.TaggedError<TuiExitError>()("TuiExitError", {
  code: Schema.Number,
}) {
  override readonly [Runtime.errorReported] = false;
}

/** A session on the server beside this terminal, revoked when the TUI exits. */
const issueLocalSession = Effect.fn("cli.tui.issueLocalSession")(function* (origin: string) {
  const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* Effect.acquireRelease(
    environmentAuth.issueSession({
      subject: "tui",
      label: "Terminal (TUI)",
      ttl: SESSION_TTL,
      client: { deviceType: "desktop", os: NodeOS.type() },
    }),
    ({ sessionId }) => environmentAuth.revokeSession(sessionId).pipe(Effect.ignore({ log: true })),
  );
  return { httpBaseUrl: origin, token: session.token };
});

type OwnServerStatus = "starting" | "running" | "failed";

// The desktop app's backoff: from half a second, doubling, up to ten.
const restartDelay = (attempt: number) =>
  Duration.min(Duration.times(Duration.millis(500), 2 ** attempt), Duration.seconds(10));
// Starts that never came up before the TUI says so, as the desktop app's three.
const FAILED_STARTS = 3;

/**
 * `t3 serve` from this same install, as the desktop app runs its own: it lives while the TUI does
 * and comes back when it crashes. A separate process keeps the server's output off the screen and
 * its work off the TUI's loop.
 */
const runOwnServer = Effect.fn("cli.tui.runOwnServer")(function* (
  flags: { readonly baseDir: Option.Option<string>; readonly devUrl: Option.Option<URL> },
  runtimeStatePath: string,
) {
  let status: OwnServerStatus = "starting";
  const listeners = new Set<() => void>();
  const setStatus = (next: OwnServerStatus) => {
    if (status === next) return;
    status = next;
    for (const listener of listeners) listener();
  };
  const executable = yield* HostProcess.ExecutablePath;
  const entry = (yield* HostProcess.IsExecutable)
    ? []
    : [...process.execArgv, (yield* HostProcess.Arguments)[1] ?? ""];
  const args = [
    "serve",
    ...Option.match(flags.baseDir, { onNone: () => [], onSome: (dir) => ["--base-dir", dir] }),
    ...Option.match(flags.devUrl, { onNone: () => [], onSome: (url) => ["--dev-url", url.href] }),
  ];
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // A restart keeps the first port, so the TUI's connection and session find it again.
  let port: number | undefined;

  const runOnce = Effect.gen(function* () {
    const handle = yield* spawner.spawn(
      ChildProcess.make(
        executable,
        [...entry, ...args, ...(port === undefined ? [] : ["--port", String(port)])],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          // In the TUI's process group, so closing the terminal stops it too.
          detached: false,
          killSignal: "SIGINT",
          forceKillAfter: "10 seconds",
        },
      ),
    );
    let ready = false;
    yield* readLiveServerRuntimeState(runtimeStatePath).pipe(
      Effect.flatMap(Effect.fromOption),
      Effect.filterOrFail((state) => state.pid === handle.pid),
      // Startup with a database migration can take a while; past this it counts as never ready.
      Effect.retry(Schedule.spaced("500 millis").pipe(Schedule.upTo({ duration: "2 minutes" }))),
      Effect.tap((state) =>
        Effect.sync(() => {
          ready = true;
          port = state.port;
          setStatus("running");
        }),
      ),
      Effect.ignore,
      Effect.forkScoped,
    );
    const code = yield* handle.exitCode.pipe(Effect.orElseSucceed(() => -1));
    return { code, ready };
  }).pipe(Effect.scoped);

  const supervise = Effect.gen(function* () {
    let failedStarts = 0;
    for (let attempt = 0; ; attempt++) {
      const { code, ready } = yield* runOnce;
      // Another server took this home; the TUI uses that one.
      if (code === SERVER_EXIT_CODE_STATE_DIR_OWNED) return;
      if (ready) attempt = failedStarts = 0;
      else failedStarts++;
      setStatus(failedStarts >= FAILED_STARTS ? "failed" : "starting");
      yield* Effect.sleep(restartDelay(attempt));
    }
  });
  yield* Effect.forkScoped(supervise);
  return {
    status: () => status,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
});

const pairFlag = Flag.String("pair").pipe(
  Flag.withDescription("Pair with a remote T3 Code server from its pairing URL."),
  Flag.optional,
);

export const tuiCommand = Command.make("tui", { ...authLocationFlags, pair: pairFlag }).pipe(
  Command.withDescription("Open T3 Code in this terminal (experimental)."),
  Command.withHandler(
    Effect.fn("cli.tui")(function* (flags) {
      if (!process.stdin.isTTY || !process.stdout.isTTY) return yield* new TuiNeedsTerminalError();
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
      });
      type LocalSession = { readonly httpBaseUrl: string; readonly token: string };
      const open = (local: {
        readonly session?: LocalSession;
        readonly waitForSession?: () => Promise<LocalSession>;
        readonly ownServer?: Effect.Success<ReturnType<typeof runOwnServer>>;
      }) =>
        Effect.promise(() => import("@t3tools/tui")).pipe(
          Effect.flatMap(({ runTui }) =>
            Effect.promise(() =>
              runTui({
                ...(local.session ? { local: local.session } : {}),
                ...(local.waitForSession ? { waitForLocal: local.waitForSession } : {}),
                ...(local.ownServer ? { ownServer: local.ownServer } : {}),
                ...(Option.isSome(flags.pair) ? { pairingUrl: flags.pair.value } : {}),
                cwd: process.cwd(),
              }),
            ),
          ),
        );
      // Pairing never opens the database, so it also works beside a server of another version.
      const code = Option.isSome(flags.pair)
        ? yield* open({})
        : yield* Effect.gen(function* () {
            const runtimeState = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
            if (Option.isSome(runtimeState)) {
              return yield* open({ session: yield* issueLocalSession(runtimeState.value.origin) });
            }
            // No server yet: start one, open from the cache meanwhile, and sign in once it's up.
            const ownServer = yield* runOwnServer(flags, config.serverRuntimeStatePath);
            const waitForServer = readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
              Effect.flatMap(Effect.fromOption),
              // A session lives a day; a TUI left waiting longer has to be restarted anyway.
              Effect.retry(Schedule.spaced("2 seconds").pipe(Schedule.upTo({ duration: "1 day" }))),
              Effect.flatMap((state) => issueLocalSession(state.origin)),
            );
            // In the command's scope, so quitting before a server answers ends the wait too.
            const waiting = yield* Effect.forkScoped(waitForServer);
            const run = Effect.runPromiseWith(yield* Effect.context<never>());
            return yield* open({
              waitForSession: () => run(Fiber.join(waiting)),
              ownServer,
            });
          }).pipe(
            Effect.scoped,
            Effect.provide(
              EnvironmentAuth.layerRuntime.pipe(
                Layer.provide(ServerConfig.layer(config)),
                Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
              ),
            ),
            Effect.provideService(References.MinimumLogLevel, "Error"),
          );
      if (code !== 0) return yield* new TuiExitError({ code });
    }),
  ),
);

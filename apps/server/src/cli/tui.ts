import * as Duration from "effect/Duration";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { Command, Flag, GlobalFlag } from "effect/cli";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeOS from "node:os";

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

/**
 * `t3 serve` from this same install, as the desktop app runs its own: it lives while the TUI does.
 * A separate process keeps the server's output off the screen and its work off the TUI's loop.
 */
const startLocalServer = Effect.fn("cli.tui.startLocalServer")(function* (flags: {
  readonly baseDir: Option.Option<string>;
  readonly devUrl: Option.Option<URL>;
}) {
  const args = [
    "serve",
    ...Option.match(flags.baseDir, { onNone: () => [], onSome: (dir) => ["--base-dir", dir] }),
    ...Option.match(flags.devUrl, { onNone: () => [], onSome: (url) => ["--dev-url", url.href] }),
  ];
  const executable = yield* HostProcess.ExecutablePath;
  const entry = (yield* HostProcess.IsExecutable)
    ? []
    : [...process.execArgv, (yield* HostProcess.Arguments)[1] ?? ""];
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* spawner.spawn(
    ChildProcess.make(executable, [...entry, ...args], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      // In the TUI's process group, so closing the terminal stops it too.
      detached: false,
      killSignal: "SIGINT",
      forceKillAfter: "10 seconds",
    }),
  );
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
        readonly startingServer?: boolean;
      }) =>
        Effect.promise(() => import("@t3tools/tui")).pipe(
          Effect.flatMap(({ runTui }) =>
            Effect.promise(() =>
              runTui({
                ...(local.session ? { local: local.session } : {}),
                ...(local.waitForSession ? { waitForLocal: local.waitForSession } : {}),
                ...(local.startingServer ? { startingLocal: true } : {}),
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
            yield* startLocalServer(flags);
            const waitForServer = readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
              Effect.flatMap(Effect.fromOption),
              // A session lives a day; a TUI left waiting longer has to be restarted anyway.
              Effect.retry(Schedule.spaced("2 seconds").pipe(Schedule.upTo({ duration: "1 day" }))),
              Effect.flatMap((state) => issueLocalSession(state.origin)),
            );
            const run = Effect.runPromiseWith(
              yield* Effect.context<
                EnvironmentAuth.EnvironmentAuth | FileSystem.FileSystem | Scope.Scope
              >(),
            );
            return yield* open({ waitForSession: () => run(waitForServer), startingServer: true });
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

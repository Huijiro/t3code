// oxlint-disable effecttsgo/node-builtin-import -- the terminal client's cache is plain files in its state folder
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  decodeOrDiscardOrchestrationCache,
  decodeStoredThreadSnapshot,
  makeStoredShellSnapshotEncoder,
  makeStoredThreadSnapshotEncoder,
  makeThreadCacheWriteOrder,
  ORCHESTRATION_CACHE_SCHEMA_VERSION,
  Persistence,
} from "@t3tools/client-runtime/platform";
import { decodeStoredShellSnapshot } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { stateDir } from "./storage.ts";

type Operation = Persistence.ConnectionPersistenceError["operation"];

const persistenceError = (operation: Operation) => (cause: unknown) =>
  new Persistence.ConnectionPersistenceError({
    operation,
    message: `Could not ${operation.replaceAll("-", " ")}: ${String(cause)}`,
  });

const StoredServerConfig = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    environmentId: EnvironmentId,
    config: ServerConfig,
  }),
);
const decodeStoredServerConfig = Schema.decodeUnknownEffect(StoredServerConfig);
const encodeStoredServerConfig = Schema.encodeEffect(StoredServerConfig);

const cacheDir = NodePath.join(stateDir, "cache");
const paths = {
  environment: (environmentId: EnvironmentId) =>
    NodePath.join(cacheDir, encodeURIComponent(environmentId)),
  shell: (environmentId: EnvironmentId) =>
    NodePath.join(paths.environment(environmentId), "shell.json"),
  serverConfig: (environmentId: EnvironmentId) =>
    NodePath.join(paths.environment(environmentId), "server-config.json"),
  thread: (environmentId: EnvironmentId, threadId: string) =>
    NodePath.join(
      paths.environment(environmentId),
      "threads",
      `${encodeURIComponent(threadId)}.json`,
    ),
};

const read = (path: string, operation: Operation) =>
  Effect.tryPromise({
    try: () => NodeFSP.readFile(path, "utf8").catch((): string | undefined => undefined),
    catch: persistenceError(operation),
  });
// Written to a temporary file and renamed, so a second TUI never reads half a file.
const write = (path: string, contents: string, operation: Operation) =>
  Effect.tryPromise({
    try: async () => {
      await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
      const temp = `${path}.${process.pid}.tmp`;
      await NodeFSP.writeFile(temp, contents, { mode: 0o600 });
      await NodeFSP.rename(temp, path);
    },
    catch: persistenceError(operation),
  });
const remove = (path: string, operation: Operation) =>
  Effect.tryPromise({
    try: () => NodeFSP.rm(path, { recursive: true, force: true }),
    catch: persistenceError(operation),
  });

const loadRecord = <A, B, E>(input: {
  readonly path: string;
  readonly operation: Operation;
  readonly decode: (raw: string) => Effect.Effect<A, E>;
  readonly select: (value: A) => Option.Option<B>;
}) =>
  read(input.path, input.operation).pipe(
    Effect.flatMap((raw) =>
      raw === undefined
        ? Effect.succeedNone
        : decodeOrDiscardOrchestrationCache(
            input.decode(raw).pipe(Effect.map(input.select)),
            remove(input.path, input.operation),
          ),
    ),
  );

/** The shell, each opened thread and the server config, so a launch shows them before it syncs. */
export const layer = Layer.sync(Persistence.EnvironmentCacheStore, () => {
  const encodeShell = makeStoredShellSnapshotEncoder({ rowsPerChunk: 64 });
  const encodeThread = makeStoredThreadSnapshotEncoder({ format: "compact" });
  const threadWriteOrder = makeThreadCacheWriteOrder();
  return Persistence.EnvironmentCacheStore.of({
    loadShell: Effect.fn("TuiCache.loadShell")((environmentId) =>
      loadRecord({
        path: paths.shell(environmentId),
        operation: "load-shell",
        decode: decodeStoredShellSnapshot,
        select: (stored) =>
          stored.environmentId === environmentId
            ? Option.some(
                stored.origin === undefined
                  ? stored.snapshot
                  : { ...stored.snapshot, origin: stored.origin },
              )
            : Option.none(),
      }),
    ),
    saveShell: Effect.fn("TuiCache.saveShell")(function* (environmentId, snapshot, origin) {
      const encoded = yield* encodeShell({
        schemaVersion: ORCHESTRATION_CACHE_SCHEMA_VERSION,
        environmentId,
        snapshot,
        ...(origin === undefined ? {} : { origin }),
      }).pipe(Effect.mapError(persistenceError("save-shell")));
      yield* write(paths.shell(environmentId), encoded, "save-shell");
    }),
    loadThread: Effect.fn("TuiCache.loadThread")((environmentId, threadId) =>
      loadRecord({
        path: paths.thread(environmentId, threadId),
        operation: "load-thread",
        decode: decodeStoredThreadSnapshot,
        select: (stored) =>
          stored.environmentId === environmentId && stored.threadId === threadId
            ? Option.some(stored.snapshot)
            : Option.none(),
      }),
    ),
    saveThread: Effect.fn("TuiCache.saveThread")(function* (environmentId, snapshot) {
      const threadId = snapshot.projection.thread.id;
      const isLatest = threadWriteOrder.beginSave(environmentId, threadId);
      const encoded = yield* encodeThread({ environmentId, threadId, snapshot }).pipe(
        Effect.mapError(persistenceError("save-thread")),
      );
      if (!isLatest()) return;
      const path = paths.thread(environmentId, threadId);
      // A thread now too large to keep must not reopen from an older copy.
      yield* Option.match(encoded, {
        onNone: () => remove(path, "save-thread"),
        onSome: (payload) => write(path, payload, "save-thread"),
      });
    }),
    removeThread: Effect.fn("TuiCache.removeThread")((environmentId, threadId) => {
      threadWriteOrder.removeThread(environmentId, threadId);
      return remove(paths.thread(environmentId, threadId), "remove-thread");
    }),
    loadServerConfig: Effect.fn("TuiCache.loadServerConfig")((environmentId) =>
      loadRecord({
        path: paths.serverConfig(environmentId),
        operation: "load-server-config",
        decode: decodeStoredServerConfig,
        select: (stored) =>
          stored.environmentId === environmentId ? Option.some(stored.config) : Option.none(),
      }),
    ),
    saveServerConfig: Effect.fn("TuiCache.saveServerConfig")(function* (environmentId, config) {
      const encoded = yield* encodeStoredServerConfig({
        schemaVersion: 1,
        environmentId,
        config,
      }).pipe(Effect.mapError(persistenceError("save-server-config")));
      yield* write(paths.serverConfig(environmentId), encoded, "save-server-config");
    }),
    // The terminal client has no source control view, so refs are never cached.
    loadVcsRefs: Effect.fn("TuiCache.loadVcsRefs")(() => Effect.succeedNone),
    saveVcsRefs: Effect.fn("TuiCache.saveVcsRefs")(() => Effect.void),
    removeVcsRefs: Effect.fn("TuiCache.removeVcsRefs")(() => Effect.void),
    clearVcsRefs: Effect.fn("TuiCache.clearVcsRefs")(() => Effect.void),
    clear: Effect.fn("TuiCache.clear")((environmentId) =>
      remove(paths.environment(environmentId), "clear-environment"),
    ),
  });
});

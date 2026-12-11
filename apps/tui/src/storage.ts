// oxlint-disable effecttsgo/node-builtin-import -- the connection catalog is one file in the terminal client's state folder
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { TokenStore } from "@t3tools/client-runtime/authorization";
import {
  ConnectionTransientError,
  CredentialStore,
  makePullRequestRoutingPermissions,
  ProfileStore,
  PullRequestRoutingPermissions,
} from "@t3tools/client-runtime/connection";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  forgetRemovedConnectionsInCatalog,
  Persistence,
  putRemoteDpopTokenInCatalog,
  registerConnectionInCatalog,
  removeCatalogValue,
  removeConnectionFromCatalog,
  replaceCatalogValue,
  setConnectionEnabledInCatalog,
  setConnectionPinnedInCatalog,
  setRoutesInCatalog,
} from "@t3tools/client-runtime/platform";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

// Never ~/.t3/userdata: that is the desktop app's live database.
export const stateDir =
  process.env.T3_TUI_HOME ??
  NodePath.join(
    process.env.XDG_STATE_HOME ?? NodePath.join(NodeOS.homedir(), ".local", "state"),
    "t3code-tui",
  );
const catalogPath = NodePath.join(stateDir, "connection-catalog.json");

const CatalogJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeCatalog = Schema.decodeEffect(CatalogJson);
const encodeCatalog = Schema.encodeEffect(CatalogJson);

const catalogError = (action: string) => (cause: unknown) =>
  new ConnectionTransientError({
    reason: "remote-unavailable",
    detail: `Could not ${action} ${catalogPath}: ${String(cause)}`,
  });

/** The whole catalog is one 0600 JSON file, cached in memory and written under a lock. */
const makeCatalog = Effect.gen(function* () {
  const cached = yield* Ref.make(Option.none<ConnectionCatalogDocument>());
  const lock = yield* Semaphore.make(1);

  const load = Effect.gen(function* () {
    const current = yield* Ref.get(cached);
    if (Option.isSome(current)) return current.value;
    const raw = yield* Effect.tryPromise({
      try: () => NodeFSP.readFile(catalogPath, "utf8").catch((): string => ""),
      catch: catalogError("read"),
    });
    const document =
      raw.trim() === ""
        ? EMPTY_CONNECTION_CATALOG_DOCUMENT
        : yield* decodeCatalog(raw).pipe(Effect.mapError(catalogError("decode")));
    yield* Ref.set(cached, Option.some(document));
    return document;
  });

  const update = (transform: (document: ConnectionCatalogDocument) => ConnectionCatalogDocument) =>
    Semaphore.withPermit(
      lock,
      Effect.gen(function* () {
        const next = transform(yield* load);
        const raw = yield* encodeCatalog(next).pipe(Effect.mapError(catalogError("encode")));
        yield* Effect.tryPromise({
          try: async () => {
            await NodeFSP.mkdir(stateDir, { recursive: true, mode: 0o700 });
            const temp = `${catalogPath}.${process.pid}.tmp`;
            await NodeFSP.writeFile(temp, raw, { mode: 0o600 });
            await NodeFSP.rename(temp, catalogPath);
          },
          catch: catalogError("write"),
        });
        yield* Ref.set(cached, Option.some(next));
      }),
    );

  return { read: Semaphore.withPermit(lock, load), update };
});

const persistenceError =
  (operation: Persistence.ConnectionPersistenceError["operation"]) =>
  (error: ConnectionTransientError) =>
    new Persistence.ConnectionPersistenceError({ operation, message: error.message });

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const catalog = yield* makeCatalog;
    const routingPermissions = yield* makePullRequestRoutingPermissions({
      read: catalog.read.pipe(Effect.map((document) => document.githubRoutingPermissions ?? [])),
      write: (githubRoutingPermissions) =>
        catalog.update((document) => ({ ...document, githubRoutingPermissions })),
    });

    const targetStore = Persistence.ConnectionTargetStore.of({
      list: catalog.read.pipe(
        Effect.map((document) => document.targets),
        Effect.mapError(persistenceError("list-targets")),
      ),
      listDisabled: catalog.read.pipe(
        Effect.map((document) => document.disabledEnvironmentIds),
        Effect.mapError(persistenceError("list-disabled-targets")),
      ),
      listRemoved: catalog.read.pipe(
        Effect.map((document) => document.removedEnvironmentIds ?? []),
        Effect.mapError(persistenceError("list-targets")),
      ),
      listPinned: catalog.read.pipe(
        Effect.map((document) => document.pinnedEnvironmentIds),
        Effect.mapError(persistenceError("list-pinned-targets")),
      ),
    });
    const registrationStore = Persistence.ConnectionRegistrationStore.of({
      register: Effect.fn("TuiConnections.register")((registration, routes) =>
        catalog
          .update((document) => registerConnectionInCatalog(document, registration, routes))
          .pipe(Effect.mapError(persistenceError("register-connection"))),
      ),
      setRoutes: Effect.fn("TuiConnections.setRoutes")((environmentId, routes) =>
        catalog
          .update((document) => setRoutesInCatalog(document, environmentId, routes))
          .pipe(Effect.mapError(persistenceError("set-connection-routes"))),
      ),
      remove: Effect.fn("TuiConnections.remove")((environmentId, options) =>
        catalog
          .update((document) => removeConnectionFromCatalog(document, environmentId, options))
          .pipe(Effect.mapError(persistenceError("remove-connection"))),
      ),
      setEnabled: Effect.fn("TuiConnections.setEnabled")((environmentId, enabled) =>
        catalog
          .update((document) => setConnectionEnabledInCatalog(document, environmentId, enabled))
          .pipe(Effect.mapError(persistenceError("set-connection-enabled"))),
      ),
      forgetRemoved: catalog
        .update(forgetRemovedConnectionsInCatalog)
        .pipe(Effect.mapError(persistenceError("remove-connection"))),
      setPinned: Effect.fn("TuiConnections.setPinned")((environmentId, pinned) =>
        catalog
          .update((document) => setConnectionPinnedInCatalog(document, environmentId, pinned))
          .pipe(Effect.mapError(persistenceError("set-connection-pinned"))),
      ),
    });
    const profileStore = ProfileStore.make({
      get: (connectionId) =>
        catalog.read.pipe(
          Effect.map((document) =>
            Option.fromUndefinedOr(
              document.profiles.find((profile) => profile.connectionId === connectionId),
            ),
          ),
        ),
      put: (profile) =>
        catalog.update((document) => ({
          ...document,
          profiles: replaceCatalogValue(document.profiles, (value) => value.connectionId, profile),
        })),
      remove: (connectionId) =>
        catalog.update((document) => ({
          ...document,
          profiles: removeCatalogValue(
            document.profiles,
            (value) => value.connectionId,
            connectionId,
          ),
        })),
    });
    const credentialStore = CredentialStore.make({
      get: (connectionId) =>
        catalog.read.pipe(
          Effect.map((document) =>
            Option.fromUndefinedOr(
              document.credentials.find((entry) => entry.connectionId === connectionId)?.credential,
            ),
          ),
        ),
      put: (connectionId, credential) =>
        catalog.update((document) => ({
          ...document,
          credentials: replaceCatalogValue(document.credentials, (value) => value.connectionId, {
            connectionId,
            credential,
          }),
        })),
      remove: (connectionId) =>
        catalog.update((document) => ({
          ...document,
          credentials: removeCatalogValue(
            document.credentials,
            (value) => value.connectionId,
            connectionId,
          ),
        })),
    });
    const tokenStore = TokenStore.make({
      get: (environmentId) =>
        catalog.read.pipe(
          Effect.map((document) =>
            Option.fromUndefinedOr(
              document.remoteDpopTokens.find((token) => token.environmentId === environmentId),
            ),
          ),
        ),
      put: (token) => catalog.update((document) => putRemoteDpopTokenInCatalog(document, token)),
      remove: (environmentId) =>
        catalog.update((document) => ({
          ...document,
          remoteDpopTokens: removeCatalogValue(
            document.remoteDpopTokens,
            (value) => value.environmentId,
            environmentId,
          ),
        })),
    });

    return Context.make(Persistence.ConnectionTargetStore, targetStore).pipe(
      Context.add(Persistence.ConnectionRegistrationStore, registrationStore),
      Context.add(PullRequestRoutingPermissions, routingPermissions),
      Context.add(ProfileStore.ConnectionProfileStore, profileStore),
      Context.add(CredentialStore.ConnectionCredentialStore, credentialStore),
      Context.add(TokenStore.RemoteDpopAccessTokenStore, tokenStore),
    );
  }),
);

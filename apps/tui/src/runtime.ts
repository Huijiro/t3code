import * as NodeOS from "node:os";

import {
  Connection,
  ConnectionBlockedError,
  Connectivity,
  Wakeups,
} from "@t3tools/client-runtime/connection";
import {
  ClientCapabilities,
  Persistence,
  PlatformConnectionSource,
} from "@t3tools/client-runtime/platform";
import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { BackgroundActivity, layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { PullRequestDiffLoader } from "@t3tools/client-runtime/state/pull-requests";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@t3tools/client-runtime/state/threads";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import * as Storage from "./storage.ts";

const layerCrypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);
const layerHttpClient = layerRemoteHttpClient((input, init) => globalThis.fetch(input, init));

// The spike pairs directly; T3 Connect sign-in is not wired, so the relay never answers.
const layerRelay = ManagedRelay.layer({
  relayUrl: "http://relay.invalid",
  clientId: RelayWebClientId,
}).pipe(
  Layer.provideMerge(
    DpopProof.layerSigner({
      keyStore: "indexed-db",
      loadOrCreateKey: Effect.fail(
        new Error("T3 Connect is not available in the terminal client."),
      ),
    }),
  ),
);

const unsupported = (feature: string) =>
  new ConnectionBlockedError({
    reason: "unsupported",
    detail: `${feature} environments are not available in the terminal client.`,
  });

const layerCapabilities = Layer.succeedContext(
  Context.make(
    ClientCapabilities.CloudSession,
    ClientCapabilities.CloudSession.of({
      identity: Effect.succeedNone,
      clerkToken: Effect.fail(unsupported("T3 Connect")),
    }),
  ).pipe(
    Context.add(
      ClientCapabilities.PrimaryEnvironmentAuth,
      ClientCapabilities.PrimaryEnvironmentAuth.of({ bearerToken: Effect.succeedNone }),
    ),
    Context.add(ClientCapabilities.AnalyticsDevice, { id: Effect.succeedNone }),
    Context.add(
      ClientCapabilities.RelayDeviceIdentity,
      ClientCapabilities.RelayDeviceIdentity.of({ deviceId: Effect.succeedNone }),
    ),
    Context.add(
      ClientCapabilities.ClientPresentation,
      ClientCapabilities.ClientPresentation.of({
        metadata: {
          label: "T3 Code TUI",
          deviceType: "desktop",
          os: NodeOS.type(),
          surface: "cli",
        },
      }),
    ),
    Context.add(
      ClientCapabilities.SshEnvironmentGateway,
      ClientCapabilities.SshEnvironmentGateway.of({
        provision: () => Effect.fail(unsupported("SSH")),
        prepare: () => Effect.fail(unsupported("SSH")),
        disconnect: () => Effect.void,
      }),
    ),
  ),
);

// No offline cache yet: every launch syncs from the server.
const layerNoCache = Layer.succeed(
  Persistence.EnvironmentCacheStore,
  Persistence.EnvironmentCacheStore.of({
    loadShell: () => Effect.succeedNone,
    saveShell: () => Effect.void,
    loadThread: () => Effect.succeedNone,
    saveThread: () => Effect.void,
    removeThread: () => Effect.void,
    loadServerConfig: () => Effect.succeedNone,
    saveServerConfig: () => Effect.void,
    loadVcsRefs: () => Effect.succeedNone,
    saveVcsRefs: () => Effect.void,
    removeVcsRefs: () => Effect.void,
    clearVcsRefs: () => Effect.void,
    clear: () => Effect.void,
  }),
);

const layerPlatform = Layer.mergeAll(
  Connectivity.layer({ status: Effect.succeed("online"), changes: Stream.never }),
  Wakeups.layer({ changes: Stream.never }),
  layerCapabilities,
  Layer.succeed(
    PlatformConnectionSource.PlatformConnectionSource,
    PlatformConnectionSource.PlatformConnectionSource.of({ registrations: Stream.empty }),
  ),
  layerNoCache,
);

const activity = BackgroundActivity.makeBackgroundActivity({
  clientKind: "unknown",
  clientId: Effect.succeed(`tui-${NodeOS.hostname()}-${process.pid}`),
  appState: { current: () => "active", onChange: () => () => {} },
});

const layerHost = Layer.mergeAll(
  Socket.layerWebSocketConstructorGlobal,
  layerHttpClient,
  layerCrypto,
  Storage.layer,
  layerPlatform,
);

const layerConnection = Layer.mergeAll(
  activity.layerReporter,
  ShellSnapshotLoader.layer,
  BoundedThreadSnapshotLoader.layer,
  PullRequestDiffLoader.layer,
  ThreadHistoryController.layer,
).pipe(
  Layer.provideMerge(
    Connection.layerWithOptions({
      sparseSettings: true,
      omitKeybindings: true,
      providerCatalogsOnDemand: true,
      pingInterval: "10 seconds",
    }),
  ),
  Layer.provideMerge(
    Layer.mergeAll(layerRelay.pipe(Layer.provideMerge(layerHost)), activity.layerObserver),
  ),
);

export const connectionAtomRuntime = Atom.runtime(layerConnection);

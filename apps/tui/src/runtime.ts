import * as NodeOS from "node:os";

import {
  Connection,
  ConnectionBlockedError,
  Connectivity,
  Wakeups,
} from "@t3tools/client-runtime/connection";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
} from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { ClientCapabilities, PlatformConnectionSource } from "@t3tools/client-runtime/platform";
import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { BackgroundActivity, layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { PullRequestDiffLoader } from "@t3tools/client-runtime/state/pull-requests";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@t3tools/client-runtime/state/threads";
import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { Atom } from "effect/reactivity";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import * as Cache from "./cache.ts";
import * as Storage from "./storage.ts";

const layerCrypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);
// oxlint-disable-next-line effecttsgo/global-fetch -- the shared HTTP client takes the platform fetch
const layerHttpClient = layerRemoteHttpClient((input, init) => globalThis.fetch(input, init));

const unsupported = (feature: string) =>
  new ConnectionBlockedError({
    reason: "unsupported",
    detail: `${feature} environments are not available in the terminal client.`,
  });

// T3 Connect sign-in is not wired yet, so the relay never answers.
const layerRelay = ManagedRelay.layer({
  relayUrl: "http://relay.invalid",
  clientId: RelayWebClientId,
}).pipe(
  Layer.provideMerge(
    DpopProof.layerSigner({
      keyStore: "indexed-db",
      loadOrCreateKey: Effect.fail(unsupported("T3 Connect")),
    }),
  ),
);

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
          label: "Terminal (TUI)",
          deviceType: "desktop",
          os: NodeOS.type(),
          surface: "tui",
        },
      }),
    ),
    Context.add(
      ClientCapabilities.SshEnvironmentGateway,
      ClientCapabilities.SshEnvironmentGateway.of({
        provision: Effect.fn("tui.ssh.provision")(() => Effect.fail(unsupported("SSH"))),
        prepare: Effect.fn("tui.ssh.prepare")(() => Effect.fail(unsupported("SSH"))),
        disconnect: Effect.fn("tui.ssh.disconnect")(() => Effect.void),
      }),
    ),
  ),
);

/** The server `t3 tui` runs beside, signed in with the session it issued; set before the first read. */
export const localServer: { current: { httpBaseUrl: string; token: string } | null } = {
  current: null,
};

const LOCAL_CONNECTION_ID = "tui-local";

const localRegistration = Effect.fn("tui.localRegistration")(
  (server: { httpBaseUrl: string; token: string }) =>
    fetchRemoteEnvironmentDescriptor({ httpBaseUrl: server.httpBaseUrl }).pipe(
      Effect.map((descriptor) => {
        const wsBaseUrl = server.httpBaseUrl.replace(/^http/, "ws");
        return new BearerConnectionRegistration({
          target: new BearerConnectionTarget({
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            connectionId: LOCAL_CONNECTION_ID,
          }),
          profile: new BearerConnectionProfile({
            connectionId: LOCAL_CONNECTION_ID,
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            httpBaseUrl: server.httpBaseUrl,
            wsBaseUrl,
          }),
          credential: new BearerConnectionCredential({ token: server.token }),
        });
      }),
      // The server may still be starting; past a minute it is not coming.
      Effect.retry(Schedule.spaced("2 seconds").pipe(Schedule.upTo({ duration: "1 minute" }))),
      Effect.map((registration) => [registration]),
      Effect.catch((error) =>
        Effect.logWarning("The local T3 Code server did not answer", error).pipe(Effect.as([])),
      ),
      Effect.provide(layerHttpClient),
    ),
);

const layerPlatform = Layer.mergeAll(
  Connectivity.layer({ status: Effect.succeed("online"), changes: Stream.never }),
  Wakeups.layer({ changes: Stream.never }),
  layerCapabilities,
  Layer.succeed(
    PlatformConnectionSource.PlatformConnectionSource,
    PlatformConnectionSource.PlatformConnectionSource.of({
      registrations: Stream.suspend(() => {
        const server = localServer.current;
        return server === null
          ? Stream.empty
          : Stream.fromEffect(localRegistration(server)).pipe(Stream.concat(Stream.never));
      }),
    }),
  ),
  Cache.layer,
);

const activity = BackgroundActivity.makeBackgroundActivity({
  clientKind: "tui",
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

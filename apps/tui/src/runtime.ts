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
import {
  ClientCapabilities,
  makeThreadTriageOutboxStore,
  PlatformConnectionSource,
  ThreadTriageOutboxStore,
  ThreadTriageOutboxStorageError,
} from "@t3tools/client-runtime/platform";
import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { BackgroundActivity, layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { PullRequestDiffLoader } from "@t3tools/client-runtime/state/pull-requests";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@t3tools/client-runtime/state/threads";
import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import * as Cache from "./cache.ts";
import { stateFile } from "./files.ts";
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
          // oxlint-disable-next-line t3code/no-untranslated-copy -- device metadata sent to the server, not copy drawn here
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

type LocalSession = { readonly httpBaseUrl: string; readonly token: string };

/** A server `t3 tui` started itself; "failed" once it keeps exiting before it comes up. */
export interface OwnServer {
  readonly status: () => "starting" | "running" | "failed";
  readonly subscribe: (listener: () => void) => () => void;
}

/** The server `t3 tui` runs beside: its session, or a wait for one to start. Set before the first read. */
export const localServer: {
  session: LocalSession | null;
  waitForSession: (() => Promise<LocalSession>) | null;
  own: OwnServer | null;
} = { session: null, waitForSession: null, own: null };

/** How the server `t3 tui` started is doing, or null when it started none. */
export const ownServerStatusAtom = Atom.make((get) => {
  const own = localServer.own;
  if (own === null) return null;
  get.addFinalizer(own.subscribe(() => get.setSelf(own.status())));
  return own.status();
});

const LOCAL_CONNECTION_ID = "tui-local";

const LocalEnvironment = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  httpBaseUrl: Schema.String,
});
type LocalEnvironment = typeof LocalEnvironment.Type;
const decodeLocalEnvironment = Schema.decodeUnknownSync(LocalEnvironment);

// Without it, a TUI started while the server is down would not know its environment or cache.
const localFile = stateFile("local-server.json");

function rememberedLocal(): LocalEnvironment | null {
  const contents = localFile.read();
  if (contents === null) return null;
  try {
    return decodeLocalEnvironment(JSON.parse(contents));
  } catch {
    return null;
  }
}

/** Whether the environment is the server `t3 tui` runs beside, on this machine. */
export function isLocalEnvironment(environmentId: string | null): boolean {
  return environmentId !== null && rememberedLocal()?.environmentId === environmentId;
}

function localRegistrationOf(local: LocalEnvironment, token: string) {
  return new BearerConnectionRegistration({
    target: new BearerConnectionTarget({
      environmentId: local.environmentId,
      label: local.label,
      connectionId: LOCAL_CONNECTION_ID,
    }),
    profile: new BearerConnectionProfile({
      connectionId: LOCAL_CONNECTION_ID,
      environmentId: local.environmentId,
      label: local.label,
      httpBaseUrl: local.httpBaseUrl,
      wsBaseUrl: local.httpBaseUrl.replace(/^http/, "ws"),
    }),
    credential: new BearerConnectionCredential({ token }),
  });
}

/** Nothing when the server never answers: an empty list would drop the remembered environment's cache. */
const signInLocally = (session: LocalSession) =>
  fetchRemoteEnvironmentDescriptor({ httpBaseUrl: session.httpBaseUrl }).pipe(
    // The server may still be starting; past a minute it is not coming.
    Effect.retry(Schedule.spaced("2 seconds").pipe(Schedule.upTo({ duration: "1 minute" }))),
    Effect.map((descriptor) => {
      const local = {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        httpBaseUrl: session.httpBaseUrl,
      };
      localFile.write(JSON.stringify(local));
      return [localRegistrationOf(local, session.token)];
    }),
    Effect.provide(layerHttpClient),
    Stream.fromEffect,
    Stream.catch((error) =>
      Stream.fromEffect(Effect.logWarning("The local T3 Code server did not answer", error)).pipe(
        Stream.drain,
      ),
    ),
  );

const localRegistrations = Stream.suspend(() => {
  const { session, waitForSession } = localServer;
  if (session !== null) return signInLocally(session);
  if (waitForSession === null) return Stream.empty;
  const remembered = rememberedLocal();
  const signedIn = Stream.fromEffect(Effect.promise(waitForSession)).pipe(
    Stream.flatMap(signInLocally),
  );
  // Until the server starts the token is never sent; the cache shows and queues wait.
  return remembered === null
    ? signedIn
    : Stream.concat(Stream.succeed([localRegistrationOf(remembered, "")]), signedIn);
}).pipe(Stream.concat(Stream.never));

const triageFile = stateFile("triage-outbox.json");

/** Settle and snooze taken offline, kept on disk until the server takes them; shared by every TUI. */
const triageOutboxStore = makeThreadTriageOutboxStore(
  (next) =>
    Effect.try({
      try: () => {
        const value = next(triageFile.read());
        if (value !== null) triageFile.write(value);
      },
      catch: (cause) => new ThreadTriageOutboxStorageError({ cause }),
    }),
  Stream.callback<void>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => triageFile.watch(() => Queue.offerUnsafe(queue, undefined))),
      (stop) => Effect.sync(stop),
    ).pipe(Effect.asVoid),
  ),
);

const layerPlatform = Layer.mergeAll(
  Connectivity.layer({ status: Effect.succeed("online"), changes: Stream.never }),
  Wakeups.layer({ changes: Stream.never }),
  layerCapabilities,
  Layer.succeed(
    PlatformConnectionSource.PlatformConnectionSource,
    PlatformConnectionSource.PlatformConnectionSource.of({
      registrations: localRegistrations,
    }),
  ),
  Cache.layer,
  Layer.succeed(ThreadTriageOutboxStore, triageOutboxStore),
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

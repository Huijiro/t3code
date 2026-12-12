import { ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";
import { createEnvironmentPresentationAtoms } from "@t3tools/client-runtime/state/presentation";
import { createEnvironmentProjectAtoms } from "@t3tools/client-runtime/state/projects";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import { createEnvironmentShellAtoms } from "@t3tools/client-runtime/state/shell";
import {
  deriveThreadActivityRun,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadShellAtoms,
  createEnvironmentThreadStateAtoms,
  createThreadEnvironmentAtoms,
  createThreadFamilyAtoms,
} from "@t3tools/client-runtime/state/threads";
import {
  buildThreadFeed,
  createThreadFeedCache,
  type ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "./runtime.ts";

export const environmentCatalog = createEnvironmentCatalogAtoms(connectionAtomRuntime);
export const environmentShell = createEnvironmentShellAtoms(connectionAtomRuntime);
export const environmentSession = createEnvironmentSessionAtoms(connectionAtomRuntime);

export const serverEnvironment = createServerEnvironmentAtoms(connectionAtomRuntime, {
  initialConfigValueAtom: environmentSession.initialConfigValueAtom,
  omitKeybindings: true,
  sparseSettings: true,
  providerCatalogsOnDemand: true,
  omitRefreshedProviders: true,
});

export const environmentPresentations = createEnvironmentPresentationAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

export const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime);
export const threadDetails = createEnvironmentThreadDetailAtoms(environmentThreads.stateAtom);
export const threadFamilies = createThreadFamilyAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const threadEnvironment = createThreadEnvironmentAtoms(
  connectionAtomRuntime,
  threadFamilies.snapshotAtom,
  environmentShell.statusAtom,
  environmentShell.commandHistoryAtom,
);

const NO_HIDDEN_TAGS = Atom.make<ReadonlyArray<string> | null>(null);

export const threadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  hiddenThreadTagsAtom: () => NO_HIDDEN_TAGS,
  threadGroupsEnabledAtom: serverEnvironment.threadGroupsEnabledAtom,
});

export const environmentProjects = createEnvironmentProjectAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
});

export interface ThreadRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export const threadKey = (ref: ThreadRef): string => scopedThreadKey(ref);

/** Each environment's connection, for the header. */
export const connectionSummaryAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const environments = [...catalog.entries].map(([environmentId, entry]) => {
    const state = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    return {
      environmentId,
      label: entry.target.label,
      phase: state?.phase ?? "connecting",
      shell: get(environmentShell.statusAtom(environmentId)),
    };
  });
  return { ready: catalog.isReady, environments };
});

export interface FeedView {
  readonly status: string;
  readonly entries: ReadonlyArray<ThreadFeedEntry>;
  readonly running: boolean;
  /** When the running run started working, for its elapsed time. */
  readonly workingSince: string | null;
  readonly hasOlder: boolean;
}

const EMPTY_FEED: FeedView = {
  status: "empty",
  entries: [],
  running: false,
  workingSince: null,
  hasOlder: false,
};

const threadFeedAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  const cache = createThreadFeedCache();
  return Atom.make((get): FeedView => {
    const state = AsyncResult.getOrElse(
      get(environmentThreads.stateAtom(environmentId, threadId)),
      () => null,
    );
    if (state === null || Option.isNone(state.data)) {
      return state === null ? EMPTY_FEED : { ...EMPTY_FEED, status: state.status };
    }
    const projection = state.data.value;
    const running = projection.runs.some((run) => run.status === "running");
    return {
      status: state.status,
      entries: buildThreadFeed(projection.visibleTurnItems, {
        attempts: projection.attempts,
        nodes: projection.nodes,
        cache,
      }),
      running,
      workingSince: running
        ? resolveThreadWorkingStartedAt({
            latestRun: deriveThreadActivityRun(projection),
            runtime: deriveThreadStructureRuntime(projection),
          })
        : null,
      hasOlder: state.history.hasMoreHistory,
    };
  });
});

export const feedAtom = (ref: ThreadRef) =>
  threadFeedAtom(JSON.stringify([ref.environmentId, ref.threadId]));

export const connectPairingUrl = createRuntimeCommand(connectionAtomRuntime, {
  label: "tui:connect-pairing-url",
  execute: (pairingUrl: string) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerPairing({ pairingUrl })),
    ),
});

import { ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createAssetEnvironmentAtoms } from "@t3tools/client-runtime/state/assets";
import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";
import { createGitEnvironmentAtoms } from "@t3tools/client-runtime/state/git";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import { createPullRequestEnvironmentAtoms } from "@t3tools/client-runtime/state/pull-requests";
import { createReviewEnvironmentAtoms } from "@t3tools/client-runtime/state/review";
import {
  createVcsActionManager,
  createVcsEnvironmentAtoms,
} from "@t3tools/client-runtime/state/vcs";
import { createEnvironmentPresentationAtoms } from "@t3tools/client-runtime/state/presentation";
import {
  createEnvironmentProjectAtoms,
  createProjectEnvironmentAtoms,
} from "@t3tools/client-runtime/state/projects";
import { createProviderWorkspaceSnapshotRefreshAtomFamily } from "@t3tools/client-runtime/providerSkills";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import { createEnvironmentShellAtoms } from "@t3tools/client-runtime/state/shell";
import {
  deriveRunlessWorkStartedAt,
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
  deriveThreadFeedPresentation,
  type ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { m } from "gt-i18n";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "./runtime.ts";

export const assetEnvironment = createAssetEnvironmentAtoms(connectionAtomRuntime);

export const environmentCatalog = createEnvironmentCatalogAtoms(connectionAtomRuntime);
/** A project's branches, for a new thread's worktree. */
export const vcsEnvironment = createVcsEnvironmentAtoms(connectionAtomRuntime);
/** Runs commit, push and pull request actions per checkout and tracks their progress. */
export const vcsActionManager = createVcsActionManager(connectionAtomRuntime);
/** Checks out a pull request's worktree for a thread started from it. */
export const gitEnvironment = createGitEnvironmentAtoms(connectionAtomRuntime);
export const pullRequestEnvironment = createPullRequestEnvironmentAtoms(connectionAtomRuntime);
/** A turn's diff, from its checkpoints. */
export const orchestrationEnvironment = createOrchestrationEnvironmentAtoms(connectionAtomRuntime);
/** A changed file's diff, for the changes panel. */
export const reviewEnvironment = createReviewEnvironmentAtoms(connectionAtomRuntime);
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
/** File search for the composer's `@` mentions. */
export const projectEnvironment = createProjectEnvironmentAtoms(connectionAtomRuntime, {
  projectAtom: environmentProjects.projectAtom,
});
/** Keeps a checkout's skills and slash commands fresh while the composer is open in it. */
export const providerWorkspaceSnapshotRefresh = createProviderWorkspaceSnapshotRefreshAtomFamily({
  providers: serverEnvironment.providersValueAtom,
  refreshProviders: serverEnvironment.refreshProviders,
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
  /**
   * The entries as shown: earlier runs folded unless expanded, long tool groups cut to a
   * "show more" row, and the thinking row. Absent, `entries` are shown as they are.
   */
  readonly present?: (
    expandedRuns: ReadonlySet<RunId>,
    expandedGroups: ReadonlySet<string>,
  ) => ReadonlyArray<ThreadFeedEntry>;
}

const EMPTY_FEED: FeedView = {
  status: "empty",
  entries: [],
  running: false,
  workingSince: null,
  hasOlder: false,
};

/** The language on screen, so feed text built from shared labels follows a switch. */
export const localeAtom = Atom.make("en");

const threadFeedAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  const cache = createThreadFeedCache();
  return Atom.make((get): FeedView => {
    const locale = get(localeAtom);
    const state = AsyncResult.getOrElse(
      get(environmentThreads.stateAtom(environmentId, threadId)),
      () => null,
    );
    if (state === null || Option.isNone(state.data)) {
      return state === null ? EMPTY_FEED : { ...EMPTY_FEED, status: state.status };
    }
    const projection = state.data.value;
    const running = projection.runs.some((run) => run.status === "running");
    const latestRun = deriveThreadActivityRun(projection);
    const runlessSince = deriveRunlessWorkStartedAt(projection);
    const activeSince =
      resolveThreadWorkingStartedAt({
        latestRun,
        runtime: deriveThreadStructureRuntime(projection),
      }) ?? runlessSince;
    const entries = buildThreadFeed(projection.visibleTurnItems, {
      attempts: projection.attempts,
      nodes: projection.nodes,
      cache,
      resolve: m,
      locale,
    });
    return {
      status: state.status,
      entries,
      running,
      workingSince: running ? activeSince : null,
      hasOlder: state.history.hasMoreHistory,
      present: (expandedRuns, expandedGroups) =>
        deriveThreadFeedPresentation(
          entries,
          latestRun,
          expandedRuns,
          expandedGroups,
          activeSince,
          runlessSince !== null,
          cache,
          undefined,
          m,
          locale,
        ),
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

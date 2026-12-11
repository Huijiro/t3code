import { ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import {
  dismissThreadUserInput,
  interruptThreadTurn,
  respondToThreadApproval,
  respondToThreadUserInput,
  setThreadRuntimeMode,
  startThreadTurn,
} from "@t3tools/client-runtime/operations";
import {
  createEnvironmentCatalogAtoms,
  enabledEnvironmentIds,
} from "@t3tools/client-runtime/state/connections";
import {
  createEnvironmentCommand,
  createRuntimeCommand,
} from "@t3tools/client-runtime/state/runtime";
import { createEnvironmentShellAtoms } from "@t3tools/client-runtime/state/shell";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadStateAtoms,
} from "@t3tools/client-runtime/state/threads";
import {
  buildThreadFeed,
  createThreadFeedCache,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type {
  EnvironmentId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "./runtime.ts";

export const environmentCatalog = createEnvironmentCatalogAtoms(connectionAtomRuntime);
export const environmentShell = createEnvironmentShellAtoms(connectionAtomRuntime);
const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime);
export const threadDetails = createEnvironmentThreadDetailAtoms(environmentThreads.stateAtom);

export interface ThreadRow {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly project: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly running: boolean;
  readonly waiting: boolean;
  readonly parentThreadId: ThreadId | null;
  readonly subagent: boolean;
}

/** Every unarchived thread across enabled environments, newest first. */
export const threadRowsAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const rows: ThreadRow[] = [];
  for (const environmentId of enabledEnvironmentIds(catalog)) {
    const shell = get(environmentShell.stateValueAtom(environmentId));
    if (Option.isNone(shell.snapshot)) continue;
    const projects = new Map(shell.snapshot.value.projects.map((p) => [p.id, p.title]));
    for (const thread of shell.snapshot.value.threads) {
      rows.push({
        environmentId,
        threadId: thread.id,
        project: projects.get(thread.projectId) ?? "?",
        title: thread.title,
        updatedAt: String(thread.updatedAt),
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        running: thread.activeRunId !== null,
        waiting: thread.pendingRuntimeRequest !== null,
        parentThreadId: thread.lineage.parentThreadId,
        subagent: thread.lineage.relationshipToParent === "subagent",
      });
    }
  }
  return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
});

/** A one-line status per environment: connection phase and shell sync. */
export const environmentStatusAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const parts: string[] = [];
  for (const [environmentId, entry] of catalog.entries) {
    const shell = get(environmentShell.statusAtom(environmentId));
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    parts.push(`${entry.target.label ?? environmentId}: ${connection?.phase ?? "?"} · ${shell}`);
  }
  return { ready: catalog.isReady, count: catalog.entries.size, text: parts.join("  ") };
});

export const threadFeedAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = key.split("\u0000") as [EnvironmentId, ThreadId];
  const cache = createThreadFeedCache();
  return Atom.make((get) => {
    const state = AsyncResult.getOrElse(
      get(environmentThreads.stateAtom(environmentId, threadId)),
      () => null,
    );
    if (state === null || Option.isNone(state.data)) {
      return { status: state?.status ?? "empty", entries: [], running: false };
    }
    const projection = state.data.value;
    const entries = buildThreadFeed(projection.visibleTurnItems, {
      attempts: projection.attempts,
      nodes: projection.nodes,
      cache,
    });
    const running = projection.runs.some((run) => run.status === "running");
    return { status: state.status, entries, running };
  });
});

export const feedKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId}\u0000${threadId}`;

export const connectPairingUrl = createRuntimeCommand(connectionAtomRuntime, {
  label: "tui:connect-pairing-url",
  execute: (pairingUrl: string) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.registerPairing({ pairingUrl })),
    ),
});

export const startTurn = createEnvironmentCommand(connectionAtomRuntime, {
  label: "tui:start-turn",
  execute: startThreadTurn,
});

export const interruptTurn = createEnvironmentCommand(connectionAtomRuntime, {
  label: "tui:interrupt-turn",
  execute: interruptThreadTurn,
});

export const respondToApproval = createEnvironmentCommand(connectionAtomRuntime, {
  label: "tui:respond-to-approval",
  execute: respondToThreadApproval,
});

export const respondToUserInput = createEnvironmentCommand(connectionAtomRuntime, {
  label: "tui:respond-to-user-input",
  execute: respondToThreadUserInput,
});

export const dismissUserInput = createEnvironmentCommand(connectionAtomRuntime, {
  label: "tui:dismiss-user-input",
  execute: dismissThreadUserInput,
});

export const setRuntimeMode = createEnvironmentCommand(connectionAtomRuntime, {
  label: "tui:set-runtime-mode",
  execute: setThreadRuntimeMode,
});

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { m, msg, type Msg, t } from "gt-i18n";
import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
import { threadWokeAt, isThreadWokeUnseen } from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";

import { markerFor, type Marker } from "./icons.ts";
import { queuedKey, type QueuedThread } from "./outbox.ts";
import { threadKey } from "./state.ts";

export type SectionId = "pinned" | "active" | "working" | "snoozed" | "settled";

const SECTION_LABELS: Record<SectionId, string | Msg> = {
  pinned: msg({ context: "sidebar section of threads" })`Pinned`,
  active: msg({ context: "sidebar section of threads" })`Active`,
  working: msg({ context: "sidebar section of threads" })`Working`,
  snoozed: msg({ context: "sidebar section of threads" })`Snoozed`,
  settled: msg({ context: "sidebar section of threads" })`Settled`,
};

/** Sections that start collapsed, with their count showing. */
export const INITIALLY_COLLAPSED = ["section:snoozed", "section:settled"];

export type SidebarRow =
  | {
      readonly kind: "section";
      readonly key: string;
      readonly label: string;
      readonly count: number;
      readonly collapsed: boolean;
    }
  | {
      readonly kind: "group";
      readonly key: string;
      readonly label: string;
      readonly collapsed: boolean;
      readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    }
  | { readonly kind: "queued"; readonly key: string; readonly item: QueuedThread }
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly shell: EnvironmentThreadShell;
      readonly depth: number;
      readonly marker: Marker | null;
      readonly unseen: boolean;
      readonly section: SectionId;
    };

export function threadMarker(shell: EnvironmentThreadShell, now: string) {
  const status = resolveThreadListRowStatus(shell);
  const unseenCompletion = hasUnseenCompletion(shell);
  const woke = isThreadWokeUnseen({
    wokeAt: threadWokeAt(shell, { now }),
    settled: shell.settledOverride === "settled",
    lastVisitedAt: shell.lastVisitedAt,
    latestRunCompletedAt: shell.latestRun?.completedAt ?? null,
  });
  return {
    status,
    marker: markerFor({ status, unseenCompletion, woke }),
    unseen: unseenCompletion || woke || status === "failed",
  };
}

const isBusySubagent = (shell: EnvironmentThreadShell) => {
  const status = resolveThreadListRowStatus(shell);
  return (
    status === "working" ||
    status === "preparing" ||
    status === "waiting" ||
    status === "approval" ||
    status === "input"
  );
};

/**
 * The sidebar as web lays it out: Pinned, Active, Working, Snoozed, Settled, with group headings
 * in Pinned and Active, and each thread's busy subagents indented under it.
 */
export function buildSidebar(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly now: string;
  readonly collapsed: ReadonlySet<string>;
  /** New threads waiting to start, listed above everything else. */
  readonly queued?: ReadonlyArray<QueuedThread>;
}): {
  readonly rows: ReadonlyArray<SidebarRow>;
  readonly order: ReadonlyArray<EnvironmentThreadShell>;
} {
  const partition = partitionThreadList({
    threads: input.threads,
    now: input.now,
    delegatedUnderParent: input.delegatedUnderParent,
    workingShelfEnabled: true,
  });
  const children = new Map<string, EnvironmentThreadShell[]>();
  for (const shell of input.threads) {
    const parentId = shell.lineage.parentThreadId;
    if (parentId == null || shell.lineage.relationshipToParent !== "subagent") continue;
    if (!isBusySubagent(shell)) continue;
    const parentKey = threadKey({ environmentId: shell.environmentId, threadId: parentId });
    children.set(parentKey, [...(children.get(parentKey) ?? []), shell]);
  }

  const rows: SidebarRow[] = [];
  const order: EnvironmentThreadShell[] = [];
  const queued = input.queued ?? [];
  if (queued.length > 0) {
    const collapsed = input.collapsed.has("section:queued");
    rows.push({
      kind: "section",
      key: "section:queued",
      label: t({ context: "sidebar section of threads" })`Queued`,
      count: queued.length,
      collapsed,
    });
    if (!collapsed) {
      for (const item of queued) rows.push({ kind: "queued", key: queuedKey(item), item });
    }
  }
  const pushThread = (shell: EnvironmentThreadShell, section: SectionId, depth: number) => {
    const key = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
    const { marker, unseen } = threadMarker(shell, input.now);
    rows.push({ kind: "thread", key, shell, depth, marker, unseen, section });
    order.push(shell);
    for (const child of children.get(key) ?? []) pushThread(child, section, depth + 1);
  };

  const sections: Array<[SectionId, readonly EnvironmentThreadShell[]]> = [
    ["pinned", partition.pinnedThreads],
    ["active", partition.activeThreads],
    ["working", partition.workingThreads],
    ["snoozed", partition.snoozedThreads],
    ["settled", partition.settledThreads],
  ];
  for (const [section, threads] of sections) {
    if (threads.length === 0) continue;
    const sectionKey = `section:${section}`;
    const collapsed = input.collapsed.has(sectionKey);
    rows.push({
      kind: "section",
      key: sectionKey,
      label: m(SECTION_LABELS[section]),
      count: threads.length,
      collapsed,
    });
    if (collapsed) continue;
    const grouped = section === "pinned" || section === "active";
    const seenGroups = new Set<string>();
    for (const shell of threads) {
      const group = grouped ? shell.group : undefined;
      if (!group) {
        pushThread(shell, section, 0);
        continue;
      }
      if (seenGroups.has(group.id)) continue;
      seenGroups.add(group.id);
      const members = threads.filter((candidate) => candidate.group?.id === group.id);
      const groupKey = `group:${section}:${shell.environmentId}:${group.id}`;
      const groupCollapsed = input.collapsed.has(groupKey);
      rows.push({
        kind: "group",
        key: groupKey,
        label: group.name,
        collapsed: groupCollapsed,
        threads: members,
      });
      if (!groupCollapsed) for (const member of members) pushThread(member, section, 1);
    }
  }
  return { rows, order };
}

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { createTestApp } from "tui";
import { describe, expect, it } from "vite-plus/test";

import { mountApp } from "./app.ts";
import {
  connectionSummaryAtom,
  feedAtom,
  serverEnvironment,
  threadDetails,
  threadShells,
} from "./state.ts";

const environmentId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");
const instanceId = ProviderInstanceId.make("codex");
const AT = "2026-12-01T10:00:00.000Z";

const thread: EnvironmentThreadShell = {
  environmentId,
  id: threadId,
  projectId: ProjectId.make("project-1"),
  title: "Fix the build",
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-5" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  linkOrigin: null,
  delegatedFrom: null,
  handoff: null,
  workflowRun: null,
  activeProviderThreadId: null,
  latestRun: null,
  runtime: null,
  latestUserMessageAt: AT,
  hasPendingApprovals: true,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  pendingBackgroundTasks: [],
  providerInstanceHistory: [instanceId],
  goal: null,
  itemCount: 0,
  visibleItemCount: 0,
  createdAt: AT,
  updatedAt: AT,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  unsettledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  pinnedAt: null,
  pinOrderKey: null,
  activeOrderKey: null,
  pullRequests: [],
  deletedAt: null,
  // The wire row the shell came from; the app reads only the shell.
  source: {} as EnvironmentThreadShell["source"],
};

const approval = {
  approvals: [
    {
      requestId: RuntimeRequestId.make("request-1"),
      requestKind: "command",
      createdAt: AT,
      detail: "rm -rf dist",
      responseCapability: "live",
    },
  ],
  userInputs: [],
} as const;

/** The app on `shells`, with no server behind it; the first has a command approval waiting. */
function mount(shells: ReadonlyArray<EnvironmentThreadShell> = [thread], columns = 100) {
  const registry = AtomRegistry.make({
    initialValues: [
      [
        connectionSummaryAtom,
        {
          ready: true,
          environments: [{ environmentId, label: "test", phase: "connected", shell: "live" }],
        },
      ],
      [threadShells.visibleThreadShellsAtom, shells],
      [threadShells.delegatedUnderParentAtom, new Set()],
      [serverEnvironment.configValueAtom(environmentId), null],
      ...shells.flatMap((shell, index) => {
        const ref = { environmentId, threadId: shell.id };
        return [
          [
            feedAtom(ref),
            { status: "ready", entries: [], running: false, workingSince: null, hasOlder: false },
          ],
          [
            threadDetails.pendingRequestsAtom(ref),
            index === 0 ? approval : { approvals: [], userInputs: [] },
          ],
        ] as const;
      }),
    ],
  });
  let test: ReturnType<typeof createTestApp> | null = null;
  const { dispose } = mountApp({}, registry, (options) => {
    test = createTestApp({ ...options, columns, rows: 30 });
    return { ...test, redraw: test.settle, exit: () => {} };
  });
  return { app: test!, [Symbol.dispose]: dispose };
}

/** The app opens on its home screen; these tests start in the first thread instead. */
function openFirstThread(app: ReturnType<typeof createTestApp>) {
  app.settle();
  app.focus("sidebar");
  app.press("j");
  app.press("enter");
  app.settle();
}

describe("key routing", () => {
  it("typing in the composer never answers a request", () => {
    using mounted = mount();
    const { app } = mounted;
    openFirstThread(app);
    expect(app.focused()).toMatch(/^composer/);
    expect(app.find("rm -rf dist")).not.toBeNull();

    app.type("yes");
    app.press("s");
    app.settle();

    expect(app.focused()).toMatch(/^composer/);
    expect(app.find("yess")).not.toBeNull();
    expect(app.find("rm -rf dist")).not.toBeNull();
  });

  it("the key after the leader goes to the leader, not the composer", () => {
    using mounted = mount();
    const { app } = mounted;
    openFirstThread(app);

    app.press("ctrl+space");
    app.press("a");
    app.settle();

    expect(app.focused()).toMatch(/^request/);
    expect(app.find("❯ a")).toBeNull();
  });
});

describe("subagents", () => {
  const childId = ThreadId.make("thread-2");
  const child: EnvironmentThreadShell = {
    ...thread,
    id: childId,
    title: "Audit the lockfile",
    hasPendingApprovals: false,
    hasPendingUserInput: true,
    lineage: { parentThreadId: threadId, relationshipToParent: "subagent", rootThreadId: threadId },
  };

  it("a subagent opens read-only beside its parent, and q closes it", () => {
    using mounted = mount([thread, child], 160);
    const { app } = mounted;
    openFirstThread(app);
    app.focus("sidebar");
    app.press("j");
    app.settle();

    expect(app.find("↳ Audit the lockfile")).not.toBeNull();
    expect(app.find("rm -rf dist")).not.toBeNull();

    app.press("enter");
    app.settle();
    expect(app.focused()).toMatch(/^subagent/);

    app.press("q");
    app.settle();
    expect(app.find("↳ Audit the lockfile")).toBeNull();
    expect(app.focused()).toMatch(/^transcript/);
  });
});

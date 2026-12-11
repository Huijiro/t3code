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

/** The app on one thread whose command approval is waiting, with no server behind it. */
function mountWithApproval() {
  const ref = { environmentId, threadId };
  const registry = AtomRegistry.make({
    initialValues: [
      [
        connectionSummaryAtom,
        {
          ready: true,
          environments: [{ environmentId, label: "test", phase: "connected", shell: null }],
        },
      ],
      [threadShells.visibleThreadShellsAtom, [thread]],
      [threadShells.delegatedUnderParentAtom, new Set()],
      [serverEnvironment.configValueAtom(environmentId), null],
      [feedAtom(ref), { status: "ready", entries: [], running: false, hasOlder: false }],
      [
        threadDetails.pendingRequestsAtom(ref),
        {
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
        },
      ],
    ],
  });
  let test: ReturnType<typeof createTestApp> | null = null;
  const { dispose } = mountApp({}, registry, (options) => {
    test = createTestApp({ ...options, columns: 100, rows: 30 });
    return { ...test, redraw: test.settle, exit: () => {} };
  });
  return { app: test!, [Symbol.dispose]: dispose };
}

describe("key routing", () => {
  it("typing in the composer never answers a request", () => {
    using mounted = mountWithApproval();
    const { app } = mounted;
    app.settle();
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
    using mounted = mountWithApproval();
    const { app } = mounted;
    app.settle();

    app.press("ctrl+space");
    app.press("a");
    app.settle();

    expect(app.focused()).toMatch(/^request/);
    expect(app.find("❯ a")).toBeNull();
  });
});

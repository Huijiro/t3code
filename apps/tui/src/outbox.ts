import {
  EnvironmentId,
  MessageId,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  PullRequestContextMetadata,
  RuntimeMode,
  ThreadGroup,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { stateFile } from "./files.ts";

/** A new thread sent while its machine was away, or that it refused; kept until it starts. */
const QueuedThread = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId: ThreadId,
  messageId: MessageId,
  title: Schema.String,
  text: Schema.String,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  group: Schema.NullOr(ThreadGroup),
  createdAt: Schema.String,
  /** A new worktree to run in; absent runs in the project folder. */
  worktree: Schema.optional(
    Schema.Struct({
      projectCwd: Schema.String,
      baseBranch: Schema.String,
      startFromOrigin: Schema.Boolean,
    }),
  ),
  /** A pull request to check out in its own worktree and run there. */
  pullRequest: Schema.optional(
    Schema.Struct({
      projectCwd: Schema.String,
      reference: Schema.String,
      metadata: Schema.NullOr(PullRequestContextMetadata),
    }),
  ),
  /** Images on this computer to send with the first message, read when it sends. */
  images: Schema.optional(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        name: Schema.String,
        mimeType: Schema.String,
        sizeBytes: Schema.Number,
      }),
    ),
  ),
  /** Why the machine refused it; it then waits for a retry instead of sending again by itself. */
  error: Schema.NullOr(Schema.String),
});
export type QueuedThread = typeof QueuedThread.Type;

const Stored = Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(QueuedThread) }));
const decode = Schema.decodeUnknownOption(Stored);
const encode = Schema.encodeSync(Stored);

export const queuedKey = (item: Pick<QueuedThread, "threadId">) => `queued:${item.threadId}`;

/** The new-thread queue on disk, shared by every TUI; `changed` runs when another one edits it. */
export function createThreadOutbox(changed: () => void) {
  const file = stateFile("thread-outbox.json");
  const load = (): ReadonlyArray<QueuedThread> => {
    const raw = file.read();
    if (raw === null) return [];
    const decoded = decode(raw);
    return decoded._tag === "Some" ? decoded.value.threads : [];
  };
  let items = load();
  const stop = file.watch(() => {
    items = load();
    changed();
  });
  // Read again before each write, so two TUIs editing the queue keep each other's entries.
  const edit = (change: (items: ReadonlyArray<QueuedThread>) => ReadonlyArray<QueuedThread>) => {
    items = change(load());
    file.write(encode({ threads: items }));
  };
  return {
    list: () => items,
    add: (item: QueuedThread) => edit((current) => [...current, item]),
    update: (threadId: ThreadId, change: Partial<Pick<QueuedThread, "error">>) =>
      edit((current) =>
        current.map((item) => (item.threadId === threadId ? { ...item, ...change } : item)),
      ),
    remove: (threadId: ThreadId) =>
      edit((current) => current.filter((item) => item.threadId !== threadId)),
    dispose: stop,
  };
}

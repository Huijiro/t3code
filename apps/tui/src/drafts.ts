// oxlint-disable effecttsgo/global-timers -- a debounce for typing, outside any Effect
import {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  PullRequestContextMetadata,
  RuntimeMode,
  ThreadGroup,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { stateFile } from "./files.ts";

const NewThreadDraft = Schema.Struct({
  environmentId: Schema.NullOr(EnvironmentId),
  projectId: Schema.NullOr(ProjectId),
  modelSelection: Schema.NullOr(ModelSelection),
  runtimeMode: Schema.NullOr(RuntimeMode),
  interactionMode: ProviderInteractionMode,
  group: Schema.NullOr(ThreadGroup),
  workspaceMode: Schema.optional(Schema.NullOr(Schema.Literals(["local", "worktree"]))),
  baseBranch: Schema.optional(Schema.NullOr(Schema.String)),
  startFromOrigin: Schema.optional(Schema.NullOr(Schema.Boolean)),
  pullRequest: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        reference: Schema.String,
        metadata: Schema.NullOr(PullRequestContextMetadata),
      }),
    ),
  ),
});

const Stored = Schema.fromJsonString(
  Schema.Struct({
    /** Unsent composer text, by thread key, and the new-thread draft's under its own key. */
    composer: Schema.Record(Schema.String, Schema.String),
    draft: Schema.NullOr(NewThreadDraft),
  }),
);
const decode = Schema.decodeUnknownOption(Stored);
const encode = Schema.encodeSync(Stored);

type Drafts = typeof Stored.Type;

const SAVE_DELAY_MS = 400;

/**
 * Unsent text and the new-thread draft, kept across launches. Several TUIs each write what they
 * hold, so the last one to save wins.
 */
export function createDraftStore() {
  const file = stateFile("drafts.json");
  const raw = file.read();
  const decoded = raw === null ? null : decode(raw);
  const loaded: Drafts = decoded?._tag === "Some" ? decoded.value : { composer: {}, draft: null };
  let pending: Drafts | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (pending === null) return;
    const composer = Object.fromEntries(
      Object.entries(pending.composer).filter(([, text]) => text.trim() !== ""),
    );
    file.write(encode({ composer, draft: pending.draft }));
    pending = null;
  };
  return {
    loaded,
    /** Saves shortly after the last change, so typing doesn't write on every key. */
    save(drafts: Drafts) {
      pending = drafts;
      if (timer === null) timer = setTimeout(flush, SAVE_DELAY_MS);
    },
    flush,
  };
}

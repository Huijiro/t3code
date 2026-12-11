// PROTOTYPE for Huijiro/t3code#15, throwaway: answering approvals and questions in the TUI.
//   node src/prototype-requests.ts [--requests dock|dialog] [--model devReplay/approval]
// Layout is the decided default (sidebar + thread). F2 switches dock <-> dialog live.
// Leader: Space outside the composer, Ctrl+Space anywhere. Leader r = next waiting thread.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/crypto-random-uuid -- throwaway prototype
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  seedUserInputDraftAnswers,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import {
  MessageId,
  type ModelSelection,
  type ProviderApprovalDecision,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import {
  center,
  createMarkdown,
  Dialog,
  drawBox,
  drawLines,
  type Frame,
  Input,
  type Key,
  type Line,
  Listbox,
  matchesShortcut,
  type Rect,
  runApp,
  ScrollArea,
  split,
  Textarea,
  text,
  truncate,
  wrap,
} from "tui";

import { createAtomView } from "./atomBridge.ts";
import {
  dismissUserInput,
  environmentStatusAtom,
  feedKey,
  interruptTurn,
  respondToApproval,
  respondToUserInput,
  setRuntimeMode,
  startTurn,
  threadDetails,
  threadFeedAtom,
  threadRowsAtom,
  type ThreadRow,
} from "./state.ts";
import { stateDir } from "./storage.ts";

NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const log = NodeFS.createWriteStream(NodePath.join(stateDir, "tui.log"), { flags: "a" });
for (const level of ["log", "info", "warn", "error", "debug", "trace"] as const) {
  console[level] = (...args: unknown[]) => log.write(`[${level}] ${NodeUtil.format(...args)}\n`);
}

const arg = (name: string) =>
  process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const modelArg = arg("--model");
const modelOverride: ModelSelection | undefined = modelArg?.includes("/")
  ? {
      instanceId: ProviderInstanceId.make(modelArg.slice(0, modelArg.indexOf("/"))),
      model: modelArg.slice(modelArg.indexOf("/") + 1),
    }
  : undefined;

const registry = AtomRegistry.make();
let redrawApp = () => {};
const atoms = createAtomView(registry, () => redrawApp());

const state = {
  presentation: (arg("--requests") === "dialog" ? "dialog" : "dock") as "dock" | "dialog",
  open: undefined as string | undefined,
  drafts: new Map<string, string>(),
  notice: "",
  leader: false,
  /** Dialog only: requests whose dialog the user opened with leader a. Nothing opens by itself. */
  shown: new Set<string>(),
  questionIndex: new Map<string, number>(),
  answers: new Map<string, Record<string, PendingUserInputDraftAnswer>>(),
  highlight: new Map<string, string>(),
  responding: new Set<string>(),
  waitingBefore: new Set<string>(),
};

const keyOf = (row: ThreadRow) => feedKey(row.environmentId, row.threadId);
const rowsNow = () => registry.get(threadRowsAtom);
const rowByKey = (key: string | undefined) => rowsNow().find((row) => keyOf(row) === key);

/** A pending request with the thread that owns it: the open thread or one of its subagents. */
type Pending =
  | { kind: "approval"; row: ThreadRow; approval: ThreadPendingApproval }
  | { kind: "question"; row: ThreadRow; input: ThreadPendingUserInput };

function pendingFor(row: ThreadRow | undefined): Pending[] {
  if (!row) return [];
  const sources = [
    row,
    ...rowsNow().filter(
      (child) =>
        child.environmentId === row.environmentId &&
        child.parentThreadId === row.threadId &&
        child.waiting,
    ),
  ];
  return sources.flatMap((source): Pending[] => {
    const requests = atoms.get(
      threadDetails.pendingRequestsAtom({
        environmentId: source.environmentId,
        threadId: source.threadId,
      }),
    );
    if (!requests) return [];
    return [
      ...requests.approvals.map((approval) => ({
        kind: "approval" as const,
        row: source,
        approval,
      })),
      ...requests.userInputs.map((input) => ({ kind: "question" as const, row: source, input })),
    ];
  });
}

const requestId = (p: Pending) =>
  p.kind === "approval" ? p.approval.requestId : p.input.requestId;

async function answerApproval(
  p: Extract<Pending, { kind: "approval" }>,
  decision: ProviderApprovalDecision,
  feedback?: string,
) {
  const id = p.approval.requestId;
  if (state.responding.has(id) || p.approval.responseCapability !== "live") {
    state.notice = "That request can no longer be answered.";
    return;
  }
  state.responding.add(id);
  const result = await runAtomCommand(registry, respondToApproval, {
    environmentId: p.row.environmentId,
    input: {
      threadId: p.row.threadId,
      requestId: id,
      decision,
      ...(feedback ? { feedback } : {}),
    },
  });
  state.responding.delete(id);
  state.notice =
    result._tag === "Success"
      ? `${decision}${feedback ? " with feedback" : ""} sent.`
      : "Answer failed.";
  focusComposer();
  redrawApp();
}

function draftsFor(p: Extract<Pending, { kind: "question" }>) {
  return seedUserInputDraftAnswers(p.input.questions, state.answers.get(p.input.requestId) ?? {});
}

function setDraft(
  p: Extract<Pending, { kind: "question" }>,
  questionId: string,
  draft: PendingUserInputDraftAnswer,
) {
  state.answers.set(p.input.requestId, {
    ...state.answers.get(p.input.requestId),
    [questionId]: draft,
  });
}

async function submitQuestion(p: Extract<Pending, { kind: "question" }>) {
  const answers = buildPendingUserInputAnswers(p.input.questions, draftsFor(p));
  if (answers === null) {
    state.notice = "Every required question needs an answer.";
    return;
  }
  state.responding.add(p.input.requestId);
  const result = await runAtomCommand(registry, respondToUserInput, {
    environmentId: p.row.environmentId,
    input: { threadId: p.row.threadId, requestId: p.input.requestId, answers },
  });
  state.responding.delete(p.input.requestId);
  state.notice = result._tag === "Success" ? "Answer sent." : "Answer failed.";
  focusComposer();
  redrawApp();
}

async function dismissQuestion(p: Extract<Pending, { kind: "question" }>) {
  if (!p.input.dismissible) {
    state.notice = "This question can't be dismissed; interrupt the turn (ctrl+x) instead.";
    return;
  }
  const result = await runAtomCommand(registry, dismissUserInput, {
    environmentId: p.row.environmentId,
    input: { threadId: p.row.threadId, requestId: p.input.requestId },
  });
  state.notice = result._tag === "Success" ? "Question dismissed." : "Dismiss failed.";
  focusComposer();
  redrawApp();
}

/** Advances to the next question, or submits on the last one. */
function nextQuestion(p: Extract<Pending, { kind: "question" }>) {
  const at = state.questionIndex.get(p.input.requestId) ?? 0;
  if (at + 1 < p.input.questions.length) state.questionIndex.set(p.input.requestId, at + 1);
  else void submitQuestion(p);
}

// Approval options: the provider's list when it sends one, otherwise the usual three.
const DECISION_KEYS: Record<ProviderApprovalDecision, string> = {
  accept: "y",
  acceptForSession: "s",
  acceptAlways: "a",
  decline: "n",
  cancel: "c",
};
function approvalOptions(approval: ThreadPendingApproval) {
  const options = approval.options ?? [
    { decision: "accept" as const, label: "Approve once" },
    { decision: "acceptForSession" as const, label: "Approve for this session" },
    { decision: "decline" as const, label: "Deny" },
  ];
  return options.map((option) => ({ ...option, key: DECISION_KEYS[option.decision] }));
}

async function send(row: ThreadRow, message: string) {
  // With an approval waiting, the composer's text is the deny feedback, as on mobile.
  const pending = pendingFor(row)[0];
  if (pending?.kind === "approval") {
    await answerApproval(
      pending,
      "decline",
      pending.approval.supportsFeedback ? message : undefined,
    );
    if (pending.approval.supportsFeedback) return;
  }
  // Replay only asks for approval when the thread itself is set to ask.
  if (modelOverride && row.runtimeMode !== "approval-required") {
    await runAtomCommand(registry, setRuntimeMode, {
      environmentId: row.environmentId,
      input: { threadId: row.threadId, runtimeMode: "approval-required" },
    });
  }
  const result = await runAtomCommand(registry, startTurn, {
    environmentId: row.environmentId,
    input: {
      threadId: row.threadId,
      message: {
        messageId: MessageId.make(crypto.randomUUID()),
        role: "user",
        text: message,
        attachments: [],
      },
      runtimeMode: modelOverride ? "approval-required" : row.runtimeMode,
      interactionMode: row.interactionMode,
      ...(modelOverride ? { modelSelection: modelOverride } : {}),
    },
  });
  if (result._tag !== "Success") state.notice = `Send failed: ${String(result.cause)}`;
  redrawApp();
}

async function interrupt() {
  const row = rowByKey(state.open);
  if (!row) return;
  const result = await runAtomCommand(registry, interruptTurn, {
    environmentId: row.environmentId,
    input: { threadId: row.threadId },
  });
  state.notice = result._tag === "Success" ? "Interrupted." : "Interrupt failed.";
  redrawApp();
}

function cut<const S extends ReadonlyArray<number>>(
  rect: Rect,
  direction: "rows" | "columns",
  sizes: S,
  gap = 0,
): { [K in keyof S]: Rect } {
  return split(rect, direction, [...sizes], gap) as unknown as { [K in keyof S]: Rect };
}

const badge = (row: ThreadRow | undefined) => (row?.waiting ? "? " : row?.running ? "● " : "  ");

let markdown: ReturnType<typeof createMarkdown> | null = null;
const layoutCache = new Map<string, { source: string; columns: number; lines: Line[] }>();
function entryLines(frame: Frame, entry: ThreadFeedEntry, columns: number): Line[] {
  markdown ??= createMarkdown(frame.styles, frame.theme);
  const muted = frame.styles.style(frame.theme.muted);
  const bold = frame.styles.style({ bold: true });
  let source: string;
  let layout: () => Line[];
  if (entry.type === "message") {
    const { role, text: body, streaming } = entry.message;
    source = `${role}\u0000${body}\u0000${streaming}`;
    layout =
      role === "user"
        ? () => [
            ...body
              .split("\n")
              .map((line, i): Line => [{ text: `${i === 0 ? "❯ " : "  "}${line}`, style: bold }]),
            [],
          ]
        : () => [...markdown!.lines(body + (streaming ? "▍" : ""), columns), []];
  } else if (entry.type === "activity-group") {
    source = entry.activities.map((a) => `${a.summary}\u0000${a.status}`).join("\u0001");
    layout = () => [
      ...entry.activities.map((activity): Line => [
        {
          text: `${activity.live ? "◌" : "·"} ${truncate(activity.summary, columns - 2)}`,
          style: muted,
        },
      ]),
      [],
    ];
  } else {
    source = entry.type;
    layout = () => [[{ text: `[${entry.type}]`, style: muted }], []];
  }
  const cached = layoutCache.get(entry.id);
  if (cached && cached.source === source && cached.columns === columns) return cached.lines;
  const lines = layout();
  layoutCache.set(entry.id, { source, columns, lines });
  return lines;
}

function transcript(frame: Frame, rect: Rect, key: string | undefined) {
  const feed = key ? atoms.get(threadFeedAtom(key)) : null;
  const lines: Line[] = [];
  if (feed) {
    for (const entry of feed.entries) lines.push(...entryLines(frame, entry, rect.columns - 1));
    if (feed.entries.length === 0)
      lines.push([
        { text: `Thread ${feed.status}…`, style: frame.styles.style(frame.theme.muted) },
      ]);
  }
  ScrollArea.Root(
    frame,
    { id: `feed:${key ?? ""}`, label: "Transcript", total: lines.length, stickToEnd: true },
    (area) =>
      ScrollArea.Viewport(area, rect, (viewport) =>
        drawLines(frame, viewport.rect, lines, viewport.api.offset()),
      ),
  );
}

function focusComposer() {
  queueMicrotask(() => app.focus("composer"));
}

/** How many rows the request body needs at this width; the card is drawn at that height. */
function cardHeight(p: Pending, columns: number) {
  if (p.kind === "approval") {
    const detail = wrap(p.approval.detail ?? "", columns).slice(0, 6).length;
    return 1 + detail + (p.approval.reason ? 1 : 0) + approvalOptions(p.approval).length + 2;
  }
  const at = state.questionIndex.get(p.input.requestId) ?? 0;
  const question = p.input.questions[at]!;
  return (
    2 +
    wrap(question.question, columns).length +
    question.options.length +
    (question.allowCustomAnswer ? 2 : 0) +
    1
  );
}

const CARD_ID = "request";
const isFocused = (id: string) => app.focused() === id || app.focused().startsWith(`${id}/`);
const OTHER_ID = "request-other";

/** The request's content: shared by the dock card and the dialog. */
function requestBody(frame: Frame, rect: Rect, p: Pending, more: number) {
  const muted = frame.theme.muted;
  const id = requestId(p);
  const source =
    p.row.threadId !== rowByKey(state.open)?.threadId
      ? ` · from subagent “${truncate(p.row.title, 30)}”`
      : "";
  const queue = more > 0 ? ` · ${more} more waiting` : "";
  let y = rect.y;
  if (p.kind === "approval") {
    text(
      frame,
      rect.x,
      y++,
      truncate(
        `⚠ Approve ${p.approval.requestKind.replaceAll("_", " ")}?${source}${queue}`,
        rect.columns,
      ),
      frame.theme.primary,
    );
    for (const line of wrap(p.approval.detail ?? "", rect.columns).slice(0, 6))
      text(frame, rect.x, y++, line);
    if (p.approval.reason)
      text(frame, rect.x, y++, truncate(`why: ${p.approval.reason}`, rect.columns), muted);
    const options = approvalOptions(p.approval);
    Listbox.Root(
      frame,
      {
        id: CARD_ID,
        label: "Approval",
        typeahead: false,
        spaceSelects: false,
        items: options.map((o) => ({
          value: o.decision,
          label: `${o.key}  ${o.label}${o.warning ? ` (${o.warning})` : ""}`,
        })),
        ...(state.highlight.get(id) ? { highlighted: state.highlight.get(id)! } : {}),
        onHighlight: (value) => state.highlight.set(id, value),
        onValueChange: (value) => void answerApproval(p, value as ProviderApprovalDecision),
      },
      (list) => Listbox.Content(list, { ...rect, y, rows: options.length }),
    );
    y += options.length + 1;
    const feedback = p.approval.supportsFeedback
      ? "type in the composer + enter = deny with feedback · "
      : "";
    text(
      frame,
      rect.x,
      y,
      truncate(`${answerHint()}${feedback}ctrl+x interrupts`, rect.columns),
      muted,
    );
    return;
  }
  const at = state.questionIndex.get(p.input.requestId) ?? 0;
  const question = p.input.questions[at]!;
  const draft = draftsFor(p)[question.id];
  const count = p.input.questions.length > 1 ? ` ${at + 1}/${p.input.questions.length}` : "";
  text(
    frame,
    rect.x,
    y++,
    truncate(`? ${question.header}${count}${source}${queue}`, rect.columns),
    frame.theme.primary,
  );
  for (const line of wrap(question.question, rect.columns))
    text(frame, rect.x, y++, line, { bold: true });
  y++;
  Listbox.Root(
    frame,
    {
      id: CARD_ID,
      label: "Choices",
      typeahead: false,
      spaceSelects: false,
      items: question.options.map((o, i) => {
        const value = o.value ?? o.label;
        const mark = question.multiSelect
          ? isPendingUserInputOptionSelected(question, draft, value)
            ? "[x] "
            : "[ ] "
          : "";
        return {
          value,
          label: truncate(
            `${i + 1}  ${mark}${o.label}${o.description === o.label ? "" : ` (${o.description})`}`,
            rect.columns - 2,
          ),
        };
      }),
      ...(state.highlight.get(`${id}:${at}`)
        ? { highlighted: state.highlight.get(`${id}:${at}`)! }
        : {}),
      onHighlight: (value) => state.highlight.set(`${id}:${at}`, value),
      onValueChange: (value) => {
        setDraft(p, question.id, togglePendingUserInputOptionSelection(question, draft, value));
        if (!question.multiSelect) nextQuestion(p);
      },
    },
    (list) => Listbox.Content(list, { ...rect, y, rows: question.options.length }),
  );
  y += question.options.length;
  if (question.allowCustomAnswer) {
    text(frame, rect.x, ++y, "o ", muted);
    Input.Root(
      frame,
      {
        id: OTHER_ID,
        value: draft?.customAnswer ?? "",
        placeholder: "Other: type your own answer, enter sends",
        onValueChange: (value) =>
          setDraft(p, question.id, setPendingUserInputCustomAnswer(question, draft, value)),
        onSubmit: () => nextQuestion(p),
      },
      (input) =>
        Input.Field(input, { ...rect, x: rect.x + 3, y, columns: rect.columns - 3, rows: 1 }),
    );
    y++;
  }
  const multi = question.multiSelect ? "x toggles · enter next · " : "";
  const dismiss = p.input.dismissible ? "d dismiss · " : "";
  text(
    frame,
    rect.x,
    y,
    truncate(
      `${answerHint()}1-9 pick · ${multi}${question.allowCustomAnswer ? "o other · " : ""}${dismiss}tab composer`,
      rect.columns,
    ),
    muted,
  );
}

const answerHint = () =>
  isFocused(CARD_ID) || isFocused(OTHER_ID) ? "" : "leader a or shift+tab to answer · ";

function sidebar(frame: Frame, rect: Rect, rows: ReadonlyArray<ThreadRow>) {
  // Subagents sit under their parent and only show while they are doing something.
  const top = rows.filter((row) => !row.subagent);
  const items = top.flatMap((row) => [
    { value: keyOf(row), label: truncate(`${badge(row)}${row.title}`, rect.columns - 2) },
    ...rows
      .filter(
        (child) =>
          child.subagent &&
          child.parentThreadId === row.threadId &&
          (child.waiting || child.running),
      )
      .map((child) => ({
        value: keyOf(child),
        label: truncate(`  └ ${badge(child)}${child.title}`, rect.columns - 2),
      })),
  ]);
  Listbox.Root(
    frame,
    {
      id: "threads",
      label: "Threads",
      activation: "automatic",
      typeahead: false,
      spaceSelects: false,
      items,
      ...(state.open ? { value: state.open } : {}),
      onValueChange: (value) => (state.open = value),
    },
    (list) => Listbox.Content(list, rect),
  );
}

function view(frame: Frame) {
  const status = atoms.get(environmentStatusAtom);
  const rows = atoms.get(threadRowsAtom);
  if (!status.ready || rows.length === 0) {
    text(frame, 1, 0, "Loading… (pair once with `node src/main.ts` first)", frame.theme.muted);
    atoms.endFrame();
    return;
  }
  const wanted = arg("--thread");
  state.open ??= keyOf(
    rows.find((r) => wanted && r.title.toLowerCase().includes(wanted.toLowerCase())) ?? rows[0]!,
  );
  const row = rowByKey(state.open);
  const [header, body, footer] = cut(frame.rect, "rows", [1, -1, 1]);

  // Off-screen requests: a counter in the header and a one-off notice when a new one arrives.
  const openThreadId = row?.threadId;
  const offscreen = rows.filter(
    (r) => r.waiting && r.threadId !== openThreadId && r.parentThreadId !== openThreadId,
  );
  for (const r of offscreen) {
    if (!state.waitingBefore.has(keyOf(r)))
      state.notice = `New request in “${truncate(r.title, 30)}” · leader r jumps there`;
  }
  state.waitingBefore = new Set(rows.filter((r) => r.waiting).map(keyOf));
  text(frame, 1, header.y, truncate(status.text, header.columns - 30), frame.theme.muted);
  if (offscreen.length > 0) {
    const label = ` ${offscreen.length} waiting elsewhere · leader r `;
    text(frame, header.columns - label.length - 1, header.y, label, { inverse: true, bold: true });
  }

  const [side, main] = cut(body, "columns", [Math.min(34, Math.floor(body.columns / 4)), -1], 1);
  sidebar(frame, side, rows);

  const pending = pendingFor(row);
  const current = pending[0];
  const docked = current && state.presentation === "dock";
  const inner = main.columns - 4;
  const cardRows = docked ? cardHeight(current, inner) + 2 : 0;
  const [title, feed, card, rule, input] = cut(main, "rows", [1, -1, cardRows, 1, 3]);
  text(
    frame,
    main.x,
    title.y,
    truncate(`${badge(row)}${row?.title ?? "-"} · ${row?.project ?? ""}`, main.columns),
    frame.theme.heading,
  );
  transcript(frame, feed, state.open);
  if (docked) {
    const box = drawBox(frame.cells, card, {
      border: "rounded",
      style: frame.styles.style(
        isFocused(CARD_ID) || isFocused(OTHER_ID) ? frame.theme.primary : frame.theme.muted,
      ),
    });
    requestBody(
      frame,
      { ...box, x: box.x + 1, columns: box.columns - 2 },
      current,
      pending.length - 1,
    );
  }
  text(frame, main.x, rule.y, "─".repeat(main.columns), frame.theme.muted);
  Textarea.Root(
    frame,
    {
      id: "composer",
      label: "Message",
      autoFocus: true,
      value: (state.open && state.drafts.get(state.open)) ?? "",
      placeholder:
        current?.kind === "approval"
          ? "Waiting on an approval: type feedback and enter to deny with it"
          : row
            ? `Message ${row.title}`
            : "No thread",
      onValueChange: (value) => state.open && state.drafts.set(state.open, value),
      onSubmit: (value) => {
        if (!row || !state.open || !value.trim()) return;
        state.drafts.set(state.open, "");
        void send(row, value.trim());
        frame.redraw();
      },
    },
    (root) => {
      text(frame, input.x, input.y, "❯", frame.theme.primary);
      Textarea.Field(root, { ...input, x: input.x + 2, columns: input.columns - 2 });
    },
  );

  if (current && state.presentation === "dialog") requestDialog(frame, current, pending.length - 1);

  // Requests never take focus by themselves: a keystroke meant for the composer (Enter, y)
  // would answer them. The prototype first did, and an Enter approved a command.
  if (current && state.presentation === "dialog" && !state.shown.has(requestId(current))) {
    const label = ` ${current.kind === "approval" ? "⚠ approval" : "? question"} waiting · leader a opens it `;
    text(frame, main.x + main.columns - label.length, rule.y, label, { inverse: true, bold: true });
  }

  const leader = state.leader ? "LEADER: r next waiting · a reopen request · esc cancel  " : "";
  const running = row?.running ? "● running · ctrl+x interrupts · " : "";
  text(
    frame,
    1,
    footer.y,
    truncate(`${leader}${running}${state.notice}`, footer.columns - 30),
    state.leader ? frame.theme.primary : frame.theme.muted,
  );
  const pill = ` ◀ F2 ▶ requests: ${state.presentation} `;
  text(frame, frame.rect.columns - pill.length - 1, footer.y, pill, { inverse: true, bold: true });
  atoms.endFrame();
}

function requestDialog(frame: Frame, p: Pending, more: number) {
  const id = requestId(p);
  const columns = Math.min(90, frame.rect.columns - 6);
  const rows = Math.min(cardHeight(p, columns - 4) + 2, frame.rect.rows - 4);
  Dialog.Root(
    frame,
    {
      id: "request-dialog",
      open: state.shown.has(id),
      title: p.kind === "approval" ? "Approval needed" : "The agent is asking",
      onOpenChange: (open) => {
        if (!open) {
          state.shown.delete(id);
          state.notice = "Request hidden · leader a reopens it";
          focusComposer();
        }
      },
      keys: (key) => requestKeys(key, p),
    },
    (root) =>
      Dialog.Content(root, center(frame.rect, columns, rows), (content) =>
        requestBody(
          frame,
          { ...content.rect, x: content.rect.x + 1, columns: content.rect.columns - 2 },
          p,
          more,
        ),
      ),
  );
}

/** Single-key answers while the request has focus. Letters are free because the list's typeahead is off. */
function requestKeys(key: Key, p: Pending): boolean {
  if (isFocused(OTHER_ID)) return false;
  const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : "";
  if (p.kind === "approval") {
    const option = approvalOptions(p.approval).find((o) => o.key === ch);
    if (!option) return false;
    void answerApproval(p, option.decision);
    return true;
  }
  const at = state.questionIndex.get(p.input.requestId) ?? 0;
  const question = p.input.questions[at]!;
  const draft = draftsFor(p)[question.id];
  if (ch >= "1" && ch <= "9" && Number(ch) <= question.options.length) {
    const option = question.options[Number(ch) - 1]!;
    setDraft(
      p,
      question.id,
      togglePendingUserInputOptionSelection(question, draft, option.value ?? option.label),
    );
    if (!question.multiSelect) nextQuestion(p);
  } else if (ch === "x" && question.multiSelect) {
    const value =
      state.highlight.get(`${p.input.requestId}:${at}`) ??
      question.options[0]?.value ??
      question.options[0]?.label;
    if (value)
      setDraft(p, question.id, togglePendingUserInputOptionSelection(question, draft, value));
  } else if (matchesShortcut(key, "enter") && question.multiSelect) nextQuestion(p);
  else if (ch === "o" && question.allowCustomAnswer) app.focus(OTHER_ID);
  else if (ch === "d") void dismissQuestion(p);
  else return false;
  return true;
}

function leaderKey(key: Key) {
  state.leader = false;
  const ch = key.name === "char" ? key.text : "";
  if (ch === "r") {
    const rows = rowsNow();
    const waiting = rows.filter((r) => r.waiting);
    if (waiting.length === 0) state.notice = "Nothing is waiting.";
    else {
      // A subagent's request is answered from its parent, where the card shows it.
      const targets = [
        ...new Set(
          waiting.map((r) =>
            keyOf(rows.find((p) => r.subagent && p.threadId === r.parentThreadId) ?? r),
          ),
        ),
      ];
      state.open = targets[(targets.indexOf(state.open ?? "") + 1) % targets.length];
      state.notice = "";
    }
  } else if (ch === "a") {
    const current = pendingFor(rowByKey(state.open))[0];
    if (current) {
      if (state.presentation === "dock") app.focus(CARD_ID);
      else state.shown.add(requestId(current));
    } else state.notice = "No request on this thread.";
  }
}

// Ctrl+Space (NUL, or CSI-u 32;5) and the other app chords are pulled out of the raw input:
// tui hands keys to the focused text field first, which would swallow them.
const GLOBAL_KEYS: Array<[RegExp, string]> = [
  [/\x00|\x1b\[32;5u/g, "leader"],
  [/\x18|\x1b\[120;5u/g, "ctrl+x"],
];
const listeners = new Set<(chunk: Uint8Array) => void>();
process.stdin.on("data", (chunk: Buffer) => {
  let data = chunk.toString("latin1");
  // The key after the leader belongs to the leader, even when a text field has focus.
  if (state.leader && /^[\x20-\x7e]$|^\x1b$/.test(data)) {
    queueMicrotask(() => {
      if (data === "\x1b") state.leader = false;
      else leaderKey({ name: "char", text: data } as Key);
      app.redraw();
    });
    return;
  }
  for (const [pattern, shortcut] of GLOBAL_KEYS) {
    data = data.replace(pattern, () => {
      queueMicrotask(() => globalShortcut(shortcut));
      return "";
    });
  }
  if (data.length > 0) for (const listener of listeners) listener(Buffer.from(data, "latin1"));
});
const filteredInput = {
  isTTY: process.stdin.isTTY,
  setRawMode: (mode: boolean) => process.stdin.setRawMode?.(mode),
  on: (_event: "data", listener: (chunk: Uint8Array) => void) => listeners.add(listener),
  off: (_event: "data", listener: (chunk: Uint8Array) => void) => listeners.delete(listener),
  write: (bytes: string | Uint8Array) => process.stdin.write?.(bytes),
  resume: () => process.stdin.resume(),
  pause: () => process.stdin.pause(),
};

function globalShortcut(shortcut: string) {
  if (shortcut === "leader") state.leader = true;
  else if (shortcut === "ctrl+x") void interrupt();
  app.redraw();
}

const app = runApp({
  view,
  input: filteredInput,
  mouse: { motion: false },
  keys: (key) => {
    let handled = true;
    const typing = isFocused("composer") || isFocused(OTHER_ID);
    if (state.leader) leaderKey(key);
    else if (matchesShortcut(key, "f2"))
      state.presentation = state.presentation === "dock" ? "dialog" : "dock";
    else if (!typing && matchesShortcut(key, "space")) state.leader = true;
    else if (isFocused("composer") && matchesShortcut(key, "escape")) app.focus("threads");
    else if (isFocused(CARD_ID) || isFocused(OTHER_ID)) {
      const current = pendingFor(rowByKey(state.open))[0];
      if (isFocused(OTHER_ID) && matchesShortcut(key, "escape")) app.focus(CARD_ID);
      else handled = current ? requestKeys(key, current) : false;
    } else handled = false;
    if (handled) app.redraw();
    return handled;
  },
});
redrawApp = () => app.redraw();

void app.done().then((code) => {
  atoms.dispose();
  registry.dispose();
  process.exit(code);
});

// Headless check: PROTOTYPE_SNAP=<file> appends the screen every 2 s until PROTOTYPE_WAIT ms.
if (process.env.PROTOTYPE_SNAP) {
  const started = Date.now();
  const timer = setInterval(() => {
    const at = ((Date.now() - started) / 1000).toFixed(0);
    NodeFS.appendFileSync(
      process.env.PROTOTYPE_SNAP!,
      [`----- t=${at}s focused=${app.focused()} leader=${state.leader}`, ...app.screen(), ""].join(
        "\n",
      ),
    );
    if (Date.now() - started > Number(process.env.PROTOTYPE_WAIT ?? 20000)) {
      clearInterval(timer);
      app.exit(0);
    }
  }, 2000);
}

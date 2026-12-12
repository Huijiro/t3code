import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  seedUserInputDraftAnswers,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ProviderApprovalDecision } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { part, plural, t } from "gt-i18n";
import {
  type Frame,
  Input,
  type Key,
  matchesShortcut,
  paint,
  type Rect,
  text,
  truncate,
  wrap,
} from "tui";

import type { AtomView } from "./atomBridge.ts";
import { threadDetails, threadEnvironment } from "./state.ts";

export const CARD_ID = "request";
export const OTHER_ID = "request-other";

/** A waiting request with the thread that owns it: the open thread or one of its subagents. */
export type Pending =
  | {
      readonly kind: "approval";
      readonly thread: EnvironmentThreadShell;
      readonly approval: ThreadPendingApproval;
    }
  | {
      readonly kind: "question";
      readonly thread: EnvironmentThreadShell;
      readonly input: ThreadPendingUserInput;
    };

type Question = Extract<Pending, { kind: "question" }>;
type Approval = Extract<Pending, { kind: "approval" }>;

export const requestId = (pending: Pending) =>
  pending.kind === "approval" ? pending.approval.requestId : pending.input.requestId;

const DECISION_KEYS: Record<ProviderApprovalDecision, string> = {
  accept: "y",
  acceptForSession: "s",
  acceptAlways: "a",
  decline: "n",
  cancel: "c",
};

/** The provider's options when it sends them, otherwise approve once, for the session, or deny. */
export function approvalOptions(approval: ThreadPendingApproval) {
  const options = approval.options ?? [
    { decision: "accept" as const, label: t`Approve once` },
    { decision: "acceptForSession" as const, label: t`Approve for this session` },
    {
      decision: "decline" as const,
      label: t({ context: "verb, refuse the agent's request" })`Deny`,
    },
  ];
  return options.map((option) => ({ ...option, key: DECISION_KEYS[option.decision] }));
}

export interface RequestContext {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly notice: (text: string) => void;
  readonly focus: (id: string) => void;
  readonly isFocused: (id: string) => boolean;
  readonly leaveCard: () => void;
}

/** Answers and drafts for the request cards; requests never take the focus by themselves. */
export function createRequests(context: RequestContext) {
  const questionIndex = new Map<string, number>();
  const answers = new Map<string, Record<string, PendingUserInputDraftAnswer>>();
  const highlight = new Map<string, number>();
  const responding = new Set<string>();

  function pendingFor(
    atoms: AtomView,
    thread: EnvironmentThreadShell | null,
    subagents: ReadonlyArray<EnvironmentThreadShell>,
  ): Pending[] {
    if (thread === null) return [];
    return [thread, ...subagents].flatMap((source): Pending[] => {
      const requests = atoms.get(
        threadDetails.pendingRequestsAtom({
          environmentId: source.environmentId,
          threadId: source.id,
        }),
      );
      if (!requests) return [];
      return [
        ...requests.approvals.map((approval): Pending => ({
          kind: "approval",
          thread: source,
          approval,
        })),
        ...requests.userInputs.map((input): Pending => ({
          kind: "question",
          thread: source,
          input,
        })),
      ];
    });
  }

  async function answerApproval(
    pending: Approval,
    decision: ProviderApprovalDecision,
    feedback?: string,
  ) {
    const id = pending.approval.requestId;
    if (responding.has(id) || pending.approval.responseCapability !== "live") {
      context.notice(t`That request can no longer be answered.`);
      return;
    }
    responding.add(id);
    const result = await runAtomCommand(context.registry, threadEnvironment.respondToApproval, {
      environmentId: pending.thread.environmentId,
      input: {
        threadId: pending.thread.id,
        requestId: id,
        decision,
        ...(feedback ? { feedback } : {}),
      },
    });
    responding.delete(id);
    context.notice(result._tag === "Success" ? "" : t`The answer did not reach the agent.`);
    context.leaveCard();
  }

  const draftsFor = (pending: Question) =>
    seedUserInputDraftAnswers(pending.input.questions, answers.get(pending.input.requestId) ?? {});

  function setDraft(pending: Question, questionId: string, draft: PendingUserInputDraftAnswer) {
    answers.set(pending.input.requestId, {
      ...answers.get(pending.input.requestId),
      [questionId]: draft,
    });
  }

  async function submitQuestion(pending: Question) {
    const built = buildPendingUserInputAnswers(pending.input.questions, draftsFor(pending));
    if (built === null) {
      context.notice(t`Every required question needs an answer.`);
      return;
    }
    responding.add(pending.input.requestId);
    const result = await runAtomCommand(context.registry, threadEnvironment.respondToUserInput, {
      environmentId: pending.thread.environmentId,
      input: { threadId: pending.thread.id, requestId: pending.input.requestId, answers: built },
    });
    responding.delete(pending.input.requestId);
    context.notice(result._tag === "Success" ? "" : t`The answer did not reach the agent.`);
    context.leaveCard();
  }

  async function dismissQuestion(pending: Question) {
    if (!pending.input.dismissible) {
      context.notice(
        t`This question can't be dismissed; ${{ key: "ctrl+x" }} interrupts the turn.`,
      );
      return;
    }
    const result = await runAtomCommand(context.registry, threadEnvironment.dismissUserInput, {
      environmentId: pending.thread.environmentId,
      input: { threadId: pending.thread.id, requestId: pending.input.requestId },
    });
    context.notice(result._tag === "Success" ? t`Question dismissed.` : t`Dismissing failed.`);
    context.leaveCard();
  }

  function nextQuestion(pending: Question) {
    const at = questionIndex.get(pending.input.requestId) ?? 0;
    if (at + 1 < pending.input.questions.length) {
      questionIndex.set(pending.input.requestId, at + 1);
    } else void submitQuestion(pending);
  }

  const currentQuestion = (pending: Question) => {
    const at = questionIndex.get(pending.input.requestId) ?? 0;
    return { at, question: pending.input.questions[at]! };
  };

  function cardHeight(pending: Pending, columns: number) {
    if (pending.kind === "approval") {
      const detail = wrap(pending.approval.detail ?? "", columns).slice(0, 6).length;
      return (
        1 +
        detail +
        (pending.approval.reason ? 1 : 0) +
        approvalOptions(pending.approval).length +
        1
      );
    }
    const { question } = currentQuestion(pending);
    return (
      1 +
      wrap(question.question, columns).length +
      question.options.length +
      (question.allowCustomAnswer ? 1 : 0) +
      1
    );
  }

  /** Draws the card's content in `rect`; `openThreadId` tells a subagent's request apart. */
  function draw(
    frame: Frame,
    rect: Rect,
    pending: Pending,
    more: number,
    fromSubagent: boolean,
    focused: boolean,
  ) {
    const muted = frame.theme.muted;
    const id = requestId(pending);
    const title = truncate(pending.thread.title, 30);
    const source = fromSubagent ? ` · ${t`from subagent "${{ title }}"`}` : "";
    const queue =
      more > 0
        ? ` · ${t`${plural({ count: more }, { one: part`${{ count: more }} more waiting`, other: part`${{ count: more }} more waiting` })}`}`
        : "";
    const hint =
      focused || context.isFocused(OTHER_ID)
        ? ""
        : `${t`${{ leader: "leader a" }} or ${{ backtab: "shift+tab" }} answers`} · `;
    let y = rect.y;
    const row = (label: string, selected: boolean) => {
      const on = selected && focused ? frame.theme.selection : {};
      if (selected && focused) paint(frame, { ...rect, y, rows: 1 }, on);
      text(frame, rect.x, y, selected ? "›" : " ", { ...on, ...frame.theme.primary });
      text(frame, rect.x + 2, y, truncate(label, rect.columns - 2), on);
      y++;
    };
    if (pending.kind === "approval") {
      text(
        frame,
        rect.x,
        y++,
        truncate(
          `${t`Approve ${{ kind: pending.approval.requestKind.replaceAll("_", " ") }}?`}${source}${queue}`,
          rect.columns,
        ),
        frame.theme.heading,
      );
      for (const line of wrap(pending.approval.detail ?? "", rect.columns).slice(0, 6)) {
        text(frame, rect.x, y++, line, frame.theme.code);
      }
      if (pending.approval.reason) {
        text(
          frame,
          rect.x,
          y++,
          truncate(t`why: ${{ reason: pending.approval.reason }}`, rect.columns),
          muted,
        );
      }
      const options = approvalOptions(pending.approval);
      const selected = highlight.get(id) ?? 0;
      options.forEach((option, index) => row(`${option.key}  ${option.label}`, index === selected));
      const feedback = pending.approval.supportsFeedback
        ? `${t`a message sent now denies with it as feedback`} · `
        : "";
      text(
        frame,
        rect.x,
        y,
        truncate(
          `${hint}${feedback}ctrl+x ${t({ context: "key hint, verb" })`interrupts`}`,
          rect.columns,
        ),
        muted,
      );
      return;
    }
    const { at, question } = currentQuestion(pending);
    const draft = draftsFor(pending)[question.id];
    const count =
      pending.input.questions.length > 1 ? ` ${at + 1}/${pending.input.questions.length}` : "";
    text(
      frame,
      rect.x,
      y++,
      truncate(`${question.header}${count}${source}${queue}`, rect.columns),
      frame.theme.muted,
    );
    for (const line of wrap(question.question, rect.columns)) {
      text(frame, rect.x, y++, line, { bold: true });
    }
    const selected = highlight.get(`${id}:${at}`) ?? 0;
    question.options.forEach((option, index) => {
      const value = option.value ?? option.label;
      const mark = question.multiSelect
        ? isPendingUserInputOptionSelected(question, draft, value)
          ? "[x] "
          : "[ ] "
        : "";
      const description =
        option.description && option.description !== option.label ? ` (${option.description})` : "";
      row(`${index + 1}  ${mark}${option.label}${description}`, index === selected);
    });
    if (question.allowCustomAnswer) {
      text(frame, rect.x, y, "  o ", muted);
      Input.Root(
        frame,
        {
          id: OTHER_ID,
          tabIndex: -1,
          value: draft?.customAnswer ?? "",
          placeholder: t`your own answer, ${{ key: "enter" }} sends`,
          onValueChange: (value) =>
            setDraft(pending, question.id, setPendingUserInputCustomAnswer(question, draft, value)),
          onSubmit: () => nextQuestion(pending),
        },
        (input) => Input.Field(input, { x: rect.x + 4, y, columns: rect.columns - 4, rows: 1 }),
      );
      y++;
    }
    const multi = question.multiSelect
      ? `x ${t({ context: "key hint, verb: selects or clears an option" })`toggles`} · enter ${t({ context: "key hint: goes to the next question" })`next`} · `
      : "";
    const dismiss = pending.input.dismissible
      ? `d ${t({ context: "key hint, verb" })`dismisses`} · `
      : "";
    const own = question.allowCustomAnswer
      ? `o ${t({ context: "key hint: type an answer of your own" })`own answer`} · `
      : "";
    const picks = t({ context: "key hint, verb: chooses an option" })`picks`;
    const leaves = t({ context: "key hint, verb: leaves the card" })`leaves`;
    text(
      frame,
      rect.x,
      y,
      truncate(`${hint}1-9 ${picks} · ${multi}${own}${dismiss}esc ${leaves}`, rect.columns),
      muted,
    );
  }

  /** Keys while the card has the focus. Letters answer only here, never from the composer. */
  function keys(key: Key, pending: Pending): boolean {
    const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : "";
    const id = requestId(pending);
    if (matchesShortcut(key, "escape")) {
      context.leaveCard();
      return true;
    }
    if (pending.kind === "approval") {
      const options = approvalOptions(pending.approval);
      const selected = highlight.get(id) ?? 0;
      if (matchesShortcut(key, "up") || ch === "k") {
        highlight.set(id, Math.max(0, selected - 1));
        return true;
      }
      if (matchesShortcut(key, "down") || ch === "j") {
        highlight.set(id, Math.min(options.length - 1, selected + 1));
        return true;
      }
      if (matchesShortcut(key, "enter")) {
        const option = options[selected];
        if (option) void answerApproval(pending, option.decision);
        return true;
      }
      const option = options.find((candidate) => candidate.key === ch);
      if (!option) return false;
      void answerApproval(pending, option.decision);
      return true;
    }
    const { at, question } = currentQuestion(pending);
    const draft = draftsFor(pending)[question.id];
    const highlightKey = `${id}:${at}`;
    const selected = highlight.get(highlightKey) ?? 0;
    const pick = (index: number) => {
      const option = question.options[index];
      if (!option) return;
      setDraft(
        pending,
        question.id,
        togglePendingUserInputOptionSelection(question, draft, option.value ?? option.label),
      );
      if (!question.multiSelect) nextQuestion(pending);
    };
    if (matchesShortcut(key, "up") || ch === "k") {
      highlight.set(highlightKey, Math.max(0, selected - 1));
    } else if (matchesShortcut(key, "down") || ch === "j") {
      highlight.set(highlightKey, Math.min(question.options.length - 1, selected + 1));
    } else if (ch >= "1" && ch <= "9") {
      pick(Number(ch) - 1);
    } else if (ch === "x" && question.multiSelect) {
      const option = question.options[selected];
      if (option) {
        setDraft(
          pending,
          question.id,
          togglePendingUserInputOptionSelection(question, draft, option.value ?? option.label),
        );
      }
    } else if (matchesShortcut(key, "enter")) {
      if (question.multiSelect) nextQuestion(pending);
      else pick(selected);
    } else if (ch === "o" && question.allowCustomAnswer) {
      context.focus(OTHER_ID);
    } else if (ch === "d") {
      void dismissQuestion(pending);
    } else return false;
    return true;
  }

  return { pendingFor, answerApproval, cardHeight, draw, keys };
}

export type Requests = ReturnType<typeof createRequests>;

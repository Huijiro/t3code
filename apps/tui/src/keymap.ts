import {
  isKeybindingChordRule,
  KEYBINDING_LEADER_STEP,
  type KeybindingCommand,
  type KeybindingRule,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import {
  advanceKeySequence,
  compileResolvedKeybindingsConfig,
  type KeySequenceCandidate,
} from "@t3tools/shared/keybindings";
import { m, msg, type Msg } from "gt-i18n";
import type { Key } from "tui";

function entry(key: string, command: KeybindingCommand): KeybindingRule {
  return { key, command, when: "tui && transcriptFocus" };
}

function tile(arrow: string, letter: string, command: KeybindingCommand): KeybindingRule[] {
  return [
    { key: `alt+${arrow}`, command, when: "tui && tiles" },
    { key: `alt+${letter}`, command, when: "tui && tiles" },
  ];
}

/** The TUI's own bindings, in `keybindings.json`'s format: a rule there with `tui` overrides them. */
export const TUI_DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  { key: "ctrl+space", command: "leader", when: "tui" },
  { key: "space", command: "leader", when: "tui && !composerFocus" },
  { key: "ctrl+p", command: "commandPalette.toggle", when: "tui" },
  // Between panes from anywhere, the composer included, as vim's window keys do.
  { key: "ctrl+h", command: "tui.focus.left", when: "tui" },
  { key: "ctrl+j", command: "tui.focus.down", when: "tui" },
  { key: "ctrl+k", command: "tui.focus.up", when: "tui" },
  { key: "ctrl+l", command: "tui.focus.right", when: "tui" },
  { key: "ctrl+x", command: "thread.stop", when: "tui" },
  { key: ["leader", "a"], command: "tui.requests.focus", when: "tui" },
  { key: ["leader", "c"], command: "chat.new", when: "tui" },
  { key: ["leader", "m"], command: "modelPicker.toggle", when: "tui" },
  { key: ["leader", "r"], command: "tui.runMode", when: "tui" },
  { key: ["leader", "t"], command: "tui.plan", when: "tui" },
  { key: ["leader", "g"], command: "tui.group", when: "tui" },
  { key: ["leader", "s"], command: "thread.settle", when: "tui" },
  { key: ["leader", "z"], command: "tui.snooze", when: "tui" },
  { key: ["leader", "w"], command: "tui.wake", when: "tui" },
  { key: ["leader", "p"], command: "thread.pin", when: "tui" },
  { key: ["leader", "n"], command: "tui.nextNeedsYou", when: "tui" },
  { key: ["leader", "u"], command: "thread.undo", when: "tui" },
  { key: ["leader", "o"], command: "tui.draftSettings", when: "tui" },
  { key: ["leader", "enter"], command: "composer.sendAndNewThread", when: "tui" },
  { key: ["leader", "."], command: "tui.threadMenu", when: "tui" },
  { key: ["leader", "d"], command: "tui.changes", when: "tui" },
  { key: ["leader", "f"], command: "tui.attach", when: "tui" },
  { key: ["leader", "b"], command: "tui.sideChats", when: "tui" },
  // The transcript: plain keys scroll a line, as the wheel does; shifted ones step by entry.
  ...(["j", "down", "ctrl+e"] as const).map((key) => entry(key, "tui.transcript.lineDown")),
  ...(["k", "up", "ctrl+y"] as const).map((key) => entry(key, "tui.transcript.lineUp")),
  ...(["shift+j", "shift+down"] as const).map((key) => entry(key, "tui.entry.next")),
  ...(["shift+k", "shift+up"] as const).map((key) => entry(key, "tui.entry.previous")),
  entry("g", "tui.entry.first"),
  entry("shift+g", "tui.entry.last"),
  entry("enter", "tui.entry.toggle"),
  entry("o", "tui.entry.open"),
  entry("y", "tui.entry.copy"),
  entry("c", "tui.entry.copyCode"),
  entry("ctrl+d", "tui.transcript.halfPageDown"),
  entry("ctrl+u", "tui.transcript.halfPageUp"),
  entry("pagedown", "tui.transcript.pageDown"),
  entry("pageup", "tui.transcript.pageUp"),
  { key: "alt+up", command: "tui.thread.moveUp", when: "tui && sidebarFocus" },
  { key: "alt+down", command: "tui.thread.moveDown", when: "tui && sidebarFocus" },
  { key: "s", command: "thread.settle", when: "tui && sidebarFocus" },
  { key: "a", command: "tui.thread.archive", when: "tui && sidebarFocus" },
  { key: "o", command: "tui.threadMenu", when: "tui && sidebarFocus" },
  ...tile("left", "h", "tui.tile.left"),
  ...tile("right", "l", "tui.tile.right"),
  ...tile("up", "k", "tui.tile.up"),
  ...tile("down", "j", "tui.tile.down"),
  { key: "alt+z", command: "tui.tile.zoom", when: "tui && tiles" },
  { key: "alt+x", command: "tui.tile.close", when: "tui && tiles" },
  // Vim's normal mode in Tiles: the tile keys need no Alt, over the entry cursor's j/k.
  ...(["h", "j", "k", "l"] as const).map((key) => ({
    key,
    command: `tui.tile.${({ h: "left", j: "down", k: "up", l: "right" } as const)[key]}` as const,
    when: "tui && tiles && vim && transcriptFocus",
  })),
  { key: "z", command: "tui.tile.zoom", when: "tui && tiles && vim && transcriptFocus" },
  { key: "x", command: "tui.tile.close", when: "tui && tiles && vim && transcriptFocus" },
];

/** What the leader bar calls each command. */
const HINT_LABELS: Partial<Record<KeybindingCommand, string | Msg>> = {
  "tui.requests.focus": msg({ context: "key hint, verb: answer the agent's request" })`answer`,
  "chat.new": msg({ context: "key hint: start a new thread" })`new`,
  "modelPicker.toggle": msg({ context: "key hint: choose the model" })`model`,
  "tui.runMode": msg({ context: "key hint: choose the run mode" })`run mode`,
  "tui.plan": msg({ context: "key hint: toggle plan mode" })`plan`,
  "tui.group": msg({ context: "key hint, verb: put the thread in a group" })`group`,
  "thread.settle": msg({ context: "key hint, verb: mark the thread settled" })`settle`,
  "tui.snooze": msg({ context: "key hint, verb: snooze the thread" })`snooze`,
  "tui.wake": msg({ context: "key hint, verb: wake a snoozed thread" })`wake`,
  "thread.pin": msg({ context: "key hint, verb: pin the thread" })`pin`,
  "tui.nextNeedsYou": msg({ context: "key hint: go to the next thread that needs you" })`next`,
  "thread.undo": msg({ context: "key hint, verb" })`undo`,
  "tui.draftSettings": msg({ context: "key hint: settings of the new-thread draft" })`draft`,
  "composer.sendAndNewThread": msg({
    context: "key hint: send, then start a new thread",
  })`send + new`,
  "tui.settings": msg({ context: "key hint: open settings" })`settings`,
  "tui.threadMenu": msg({ context: "key hint: open the thread's menu" })`thread…`,
  "tui.changes": msg({ context: "key hint: show the code changes" })`changes`,
  "tui.attach": msg({ context: "key hint: attach an image to the message" })`image`,
  "tui.sideChats": msg({ context: "key hint: open the thread's side chats" })`side chats`,
  "tui.thread.archive": msg({ context: "key hint, verb: archive the thread" })`archive`,
  "commandPalette.toggle": msg({ context: "key hint: open the command palette" })`palette`,
  "thread.stop": msg({ context: "key hint, verb: interrupt the agent" })`interrupt`,
};

/** The keys that finish an armed sequence, each once, labelled with what it runs. */
export function sequenceHints(
  candidates: ReadonlyArray<Candidate>,
  pressed: number,
): Array<readonly [string, string]> {
  const hints = new Map<string, string>();
  for (const candidate of candidates) {
    const step = candidate.steps[pressed];
    if (!step) continue;
    const more = candidate.steps.length > pressed + 1 ? " …" : "";
    const label = HINT_LABELS[candidate.command];
    hints.set(shortcutLabel(step), (label === undefined ? candidate.command : m(label)) + more);
  }
  return [...hints];
}

const DEFAULTS = compileResolvedKeybindingsConfig(TUI_DEFAULT_KEYBINDINGS);

/** Where the focus is, as `when` clauses name it. */
export interface KeyContext {
  readonly composerFocus: boolean;
  readonly transcriptFocus: boolean;
  readonly sidebarFocus: boolean;
  readonly vimNormal: boolean;
  readonly vimInsert: boolean;
  /** The Tiles layout is on, zoomed or not. */
  readonly tiles: boolean;
  /** The Vim mode setting is on. */
  readonly vim: boolean;
}

const mentionsTui = (node: KeybindingWhenNode | undefined): boolean => {
  if (node === undefined) return false;
  switch (node.type) {
    case "identifier":
      return node.name === "tui";
    case "not":
      return mentionsTui(node.node);
    default:
      return mentionsTui(node.left) || mentionsTui(node.right);
  }
};

function evaluate(node: KeybindingWhenNode | undefined, context: Record<string, boolean>): boolean {
  if (node === undefined) return true;
  switch (node.type) {
    case "identifier":
      return node.name === "true" || context[node.name] === true;
    case "not":
      return !evaluate(node.node, context);
    case "and":
      return evaluate(node.left, context) && evaluate(node.right, context);
    case "or":
      return evaluate(node.left, context) || evaluate(node.right, context);
  }
}

const ARROWS: Record<string, string> = {
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
};

/** Whether a terminal key is the chord. Older terminals report shift only as a capital letter. */
export function keyMatches(key: Key, shortcut: KeybindingShortcut): boolean {
  if (shortcut.metaKey) return false;
  if (key.ctrl !== (shortcut.ctrlKey || shortcut.modKey) || key.alt !== shortcut.altKey)
    return false;
  const base = key.base === "space" ? " " : key.base.toLowerCase();
  const name = ARROWS[base] ?? base;
  if (name !== shortcut.key && base !== shortcut.key) return false;
  const shifted = key.shift || (key.name === "char" && key.text !== key.text.toLowerCase());
  return shifted === shortcut.shiftKey;
}

const ARROW_GLYPHS: Record<string, string> = { up: "↑", down: "↓", left: "←", right: "→" };

export function shortcutLabel(shortcut: KeybindingShortcut): string {
  const parts = [
    ...(shortcut.ctrlKey || shortcut.modKey ? ["ctrl"] : []),
    ...(shortcut.altKey ? ["alt"] : []),
    ...(shortcut.shiftKey && shortcut.key.length > 1 ? ["shift"] : []),
  ];
  const key =
    shortcut.key === " "
      ? "space"
      : shortcut.shiftKey && shortcut.key.length === 1
        ? shortcut.key.toUpperCase()
        : (ARROW_GLYPHS[shortcut.key] ?? shortcut.key);
  return [...parts, key].join("+");
}

export type Candidate = KeySequenceCandidate<KeybindingCommand>;

export type KeyOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "run"; readonly command: KeybindingCommand }
  | { readonly kind: "armed"; readonly candidates: ReadonlyArray<Candidate> }
  | { readonly kind: "cancelled" };

/**
 * The TUI's bindings: its defaults, then every rule in the server's `keybindings.json` that names
 * `tui`, so the user's win. Web's own defaults never apply here.
 */
export function createKeymap(server: ResolvedKeybindingsConfig | null) {
  const rules = [...DEFAULTS, ...(server ?? []).filter((rule) => mentionsTui(rule.whenAst))];

  function active(context: KeyContext) {
    const flags: Record<string, boolean> = { tui: true, ...context };
    const applies = rules.filter((rule) => evaluate(rule.whenAst, flags));
    // Unlike web, several leaders can apply at once: ctrl+space anywhere, space outside the composer.
    const leaders = applies.flatMap((rule) =>
      rule.command === "leader" && isKeybindingChordRule(rule) ? [rule.shortcut] : [],
    );
    const sequences: Candidate[] = [];
    for (const rule of applies) {
      if (isKeybindingChordRule(rule)) continue;
      const usesLeader = rule.sequence.includes(KEYBINDING_LEADER_STEP);
      for (const leader of usesLeader ? leaders : [null]) {
        const steps = rule.sequence.map((step) =>
          step === KEYBINDING_LEADER_STEP ? leader! : step,
        );
        sequences.push({ command: rule.command, steps });
      }
    }
    return { applies, leaders, sequences };
  }

  return {
    /** A key with nothing armed: a chord's command, or the start of a sequence such as the leader. */
    press(key: Key, context: KeyContext): KeyOutcome {
      const { applies, sequences } = active(context);
      const chord = applies.findLast(
        (rule) =>
          isKeybindingChordRule(rule) &&
          rule.command !== "leader" &&
          keyMatches(key, rule.shortcut),
      );
      const started = advanceKeySequence(sequences, 0, (shortcut) => keyMatches(key, shortcut));
      if (started.kind === "armed") return { kind: "armed", candidates: started.candidates };
      if (chord) return { kind: "run", command: chord.command };
      if (started.kind === "completed") return { kind: "run", command: started.candidate.command };
      return { kind: "none" };
    },
    /** The key a command is on where the focus is, for hints; null when it has none. */
    label(command: KeybindingCommand, context: KeyContext): string | null {
      const { applies, leaders } = active(context);
      const chords = applies.filter(isKeybindingChordRule);
      // A key a later rule gives another command isn't this one's any more.
      const on = chords.filter(
        (each, index) =>
          each.command === command &&
          !chords
            .slice(index + 1)
            .some(
              (later) =>
                later.command !== command &&
                shortcutLabel(later.shortcut) === shortcutLabel(each.shortcut),
            ),
      );
      // The user's own binding, else the first default: j before ↓.
      const rule = on.findLast((each) => !DEFAULTS.includes(each)) ?? on[0];
      if (rule && isKeybindingChordRule(rule)) return shortcutLabel(rule.shortcut);
      // A sequence, with the last leader that works here (the user's, else space outside the composer).
      const sequence = applies.findLast(
        (each) => !isKeybindingChordRule(each) && each.command === command,
      );
      if (!sequence || isKeybindingChordRule(sequence)) return null;
      const steps = sequence.sequence.map((step) =>
        step === KEYBINDING_LEADER_STEP ? leaders.at(-1) : step,
      );
      return steps.every((step) => step !== undefined)
        ? steps.map((step) => shortcutLabel(step!)).join(" ")
        : null;
    },
    /** The next key of an armed sequence; `pressed` steps are already matched. */
    continue(key: Key, candidates: ReadonlyArray<Candidate>, pressed: number): KeyOutcome {
      const outcome = advanceKeySequence(candidates, pressed, (shortcut) =>
        keyMatches(key, shortcut),
      );
      if (outcome.kind === "completed") return { kind: "run", command: outcome.candidate.command };
      if (outcome.kind === "armed") return { kind: "armed", candidates: outcome.candidates };
      return { kind: "cancelled" };
    },
  };
}

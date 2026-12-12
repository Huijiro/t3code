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
import type { Key } from "tui";

/** The TUI's own bindings, in `keybindings.json`'s format: a rule there with `tui` overrides them. */
export const TUI_DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  { key: "ctrl+space", command: "leader", when: "tui" },
  { key: "space", command: "leader", when: "tui && !composerFocus" },
  { key: "ctrl+p", command: "commandPalette.toggle", when: "tui" },
  { key: "ctrl+k", command: "commandPalette.toggle", when: "tui" },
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
];

/** What the leader bar calls each command. */
const HINT_LABELS: Partial<Record<KeybindingCommand, string>> = {
  "tui.requests.focus": "answer",
  "chat.new": "new",
  "modelPicker.toggle": "model",
  "tui.runMode": "run mode",
  "tui.plan": "plan",
  "tui.group": "group",
  "thread.settle": "settle",
  "tui.snooze": "snooze",
  "tui.wake": "wake",
  "thread.pin": "pin",
  "tui.nextNeedsYou": "next",
  "thread.undo": "undo",
  "tui.draftSettings": "draft",
  "composer.sendAndNewThread": "send + new",
  "tui.settings": "settings",
  "commandPalette.toggle": "palette",
  "thread.stop": "interrupt",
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
    hints.set(shortcutLabel(step), (HINT_LABELS[candidate.command] ?? candidate.command) + more);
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
        : shortcut.key;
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
    return { applies, sequences };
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

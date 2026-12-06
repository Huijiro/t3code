import {
  KeybindingRule as KeybindingRuleSchema,
  type KeybindingCommand,
  type KeybindingKey,
  type KeybindingRule,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { keybindingKeyValue, ruleKeyInput } from "../components/settings/KeybindingsSettings.logic";
import { m } from "../i18n/messages";

const PROJECT_SCRIPT_KEYBINDING_INVALID_MESSAGE = msg("Invalid keybinding.");

const decodeKeybindingRule = Schema.decodeUnknownOption(KeybindingRuleSchema);

function normalizeProjectScriptKeybindingInput(
  keybinding: string | null | undefined,
): string | null {
  const trimmed = keybinding?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

export function decodeProjectScriptKeybindingRule(input: {
  keybinding: string | null | undefined;
  command: KeybindingCommand | null;
}): KeybindingRule | null {
  const normalizedKey = normalizeProjectScriptKeybindingInput(input.keybinding);
  if (!normalizedKey) return null;

  if (input.command === null) {
    throw new Error(m(PROJECT_SCRIPT_KEYBINDING_INVALID_MESSAGE));
  }

  const decoded = decodeKeybindingRule({
    key: keybindingKeyValue(normalizedKey),
    command: input.command,
  });
  if (decoded._tag === "None") {
    throw new Error(m(PROJECT_SCRIPT_KEYBINDING_INVALID_MESSAGE));
  }
  return decoded.value;
}

export function sameKeybindingKey(left: KeybindingKey, right: KeybindingKey): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** The editor's value for a command's last rule: a chord, or a sequence's steps separated by spaces. */
export function keybindingValueForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand | null,
): string | null {
  if (command === null) return null;
  // Script editors cannot edit conditional shortcuts, so they show and replace only plain ones.
  const binding = keybindings.findLast(
    (candidate) => candidate.command === command && !candidate.whenAst,
  );
  return binding ? ruleKeyInput(binding) : null;
}

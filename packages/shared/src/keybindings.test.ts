import {
  MAX_KEYBINDINGS_COUNT,
  canonicalJsonDigest,
  isKeybindingChordRule,
  type ResolvedKeybindingChordRule,
  type KeybindingRule,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_KEYBINDINGS,
  DEFAULT_RESOLVED_KEYBINDINGS,
  KEYBINDINGS_DEFAULTS_DIGEST,
  compileResolvedKeybindingsConfig,
  extractKeybindingOverrides,
  advanceKeySequence,
  compileResolvedKeybindingRule,
  matchesKeybindingShortcut,
  mergeWithDefaultKeybindings,
  parseKeybindingShortcut,
  resolveShortcutForComposerModifier,
} from "./keybindings.ts";

describe("KEYBINDINGS_DEFAULTS_DIGEST", () => {
  it("computes a stable deterministic hex digest that changes when defaults change", () => {
    expect(KEYBINDINGS_DEFAULTS_DIGEST).toMatch(/^[0-9a-f]{16}$/);
    const modifiedDefaults = compileResolvedKeybindingsConfig(
      DEFAULT_KEYBINDINGS.map((rule) =>
        rule.command === "sidebar.toggle" ? { ...rule, key: "mod+shift+b" } : rule,
      ),
    );
    expect(
      canonicalJsonDigest({ maxCount: MAX_KEYBINDINGS_COUNT, defaults: modifiedDefaults }),
    ).not.toBe(KEYBINDINGS_DEFAULTS_DIGEST);
  });
});

describe("extractKeybindingOverrides", () => {
  it("returns an empty override list for default keybindings", () => {
    const overrides = extractKeybindingOverrides(DEFAULT_RESOLVED_KEYBINDINGS);

    expect(overrides).toEqual([]);
    expect(mergeWithDefaultKeybindings(overrides)).toEqual(DEFAULT_RESOLVED_KEYBINDINGS);

    const legacyBytes = Buffer.byteLength(JSON.stringify(DEFAULT_RESOLVED_KEYBINDINGS));
    const compactBytes = Buffer.byteLength(JSON.stringify(overrides));
    expect(legacyBytes).toBeGreaterThan(10_000);
    expect(compactBytes).toBe(2);
  });

  it("extracts only overridden commands including unbinds, sibling defaults, and scripts", () => {
    const customOverrides: KeybindingRule[] = [
      { key: "mod+shift+o", command: "chat.new", when: "!terminalFocus" },
      { key: "mod+alt+y", command: "terminal.toggle" },
      { key: "mod+d", command: "diff.toggle", when: "false" },
      { key: "mod+alt+n", command: "chat.new" },
      { key: "mod+shift+b", command: "script.build.run" },
    ];
    const resolved = mergeWithDefaultKeybindings(compileResolvedKeybindingsConfig(customOverrides));
    const overrides = extractKeybindingOverrides(resolved);

    // `chat.new` carries both its retained sibling default and its new binding because
    // `mergeWithDefaultKeybindings` replaces all defaults for any overridden command.
    expect(overrides.map((rule) => rule.command)).toEqual([
      "chat.new",
      "terminal.toggle",
      "diff.toggle",
      "chat.new",
      "script.build.run",
    ]);

    const merged = mergeWithDefaultKeybindings(overrides);
    expect(merged).toEqual(resolved);
    const modifierKey = (
      rule: ResolvedKeybindingsConfig[number],
      isMac: boolean,
      composerRequiresModifier: boolean,
    ) => {
      if (!isKeybindingChordRule(rule)) return "sequence";
      const shortcut = resolveShortcutForComposerModifier(rule, composerRequiresModifier);
      return `${shortcut.metaKey || (isMac && shortcut.modKey)}|${shortcut.ctrlKey || (!isMac && shortcut.modKey)}|${shortcut.shiftKey}|${shortcut.altKey}`;
    };
    for (const isMac of [true, false]) {
      for (const composerRequiresModifier of [false, true]) {
        for (const modifiers of new Set(
          resolved.map((rule) => modifierKey(rule, isMac, composerRequiresModifier)),
        )) {
          expect(
            merged.filter(
              (rule) => modifierKey(rule, isMac, composerRequiresModifier) === modifiers,
            ),
          ).toEqual(
            resolved.filter(
              (rule) => modifierKey(rule, isMac, composerRequiresModifier) === modifiers,
            ),
          );
        }
      }
    }

    const legacyBytes = Buffer.byteLength(JSON.stringify(resolved));
    const compactBytes = Buffer.byteLength(JSON.stringify(overrides));
    expect(compactBytes / legacyBytes).toBeLessThan(0.1);

    // Replacing single-rule defaults in place (appending the override to the end) also compacts.
    const singleRuleEdited = compileResolvedKeybindingsConfig([
      ...DEFAULT_KEYBINDINGS.filter(
        (rule) => rule.command !== "terminal.toggle" && rule.command !== "diff.toggle",
      ),
      { key: "mod+alt+y", command: "terminal.toggle" },
      { key: "mod+d", command: "diff.toggle", when: "false" },
      { key: "mod+shift+b", command: "script.build.run" },
    ]);
    const singleRuleOverrides = extractKeybindingOverrides(singleRuleEdited);
    expect(singleRuleOverrides.map((rule) => rule.command)).toEqual([
      "terminal.toggle",
      "diff.toggle",
      "script.build.run",
    ]);
    expect(mergeWithDefaultKeybindings(singleRuleOverrides)).toEqual(singleRuleEdited);
  });

  it("falls back to the full list when re-merging would invert same-key precedence", () => {
    const resolved = compileResolvedKeybindingsConfig([
      { key: "mod+j", command: "script.before-default.run" },
      ...DEFAULT_KEYBINDINGS,
    ]);
    const extracted = extractKeybindingOverrides(resolved);

    // Re-merging just the script override would move default `terminal.toggle` ahead of it.
    expect(extracted).toBe(resolved);
    expect(extracted).toHaveLength(resolved.length);
    expect(mergeWithDefaultKeybindings(extracted)).toEqual(resolved);

    const overflowScripts: KeybindingRule[] = Array.from(
      { length: MAX_KEYBINDINGS_COUNT },
      (_, index) => ({
        key: "mod+alt+f1",
        command: `script.overflow-${index}.run`,
      }),
    );
    const overflowResolved: ResolvedKeybindingsConfig =
      compileResolvedKeybindingsConfig(overflowScripts);
    const overflowExtracted = extractKeybindingOverrides(overflowResolved);
    expect(overflowExtracted).toBe(overflowResolved);
    expect(mergeWithDefaultKeybindings(overflowExtracted)).toEqual(overflowResolved);
  });

  it("preserves precedence under composerRequiresModifier when default steer rules are reordered", () => {
    const defaultSteerRules = DEFAULT_KEYBINDINGS.filter(
      (rule) => rule.command === "thread.steerQueuedMessage",
    );
    expect(defaultSteerRules.map((rule) => rule.key)).toEqual(["mod+shift+enter", "ctrl+enter"]);

    const reorderedSteer = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig(defaultSteerRules),
    );
    const extracted = extractKeybindingOverrides(reorderedSteer);

    // Stripping the identical steer rules back to [] would restore default order, where
    // `composer.sendAlternate` / `composer.sendBackground` / `composer.sendAndNextThread`
    // transform to `mod+shift+enter` later.
    expect(extracted).toBe(reorderedSteer);
    const roundTripped = mergeWithDefaultKeybindings(extracted);
    expect(roundTripped).toEqual(reorderedSteer);
    const modShiftSteerIndex = roundTripped.findIndex(
      (rule) =>
        isKeybindingChordRule(rule) &&
        rule.command === "thread.steerQueuedMessage" &&
        rule.shortcut.modKey &&
        rule.shortcut.shiftKey,
    );
    const ctrlEnterSteerIndex = roundTripped.findIndex(
      (rule) =>
        isKeybindingChordRule(rule) &&
        rule.command === "thread.steerQueuedMessage" &&
        rule.shortcut.ctrlKey &&
        !rule.shortcut.modKey &&
        !rule.shortcut.shiftKey,
    );
    const sendAltIndex = roundTripped.findIndex(
      (rule) => rule.command === "composer.sendAlternate",
    );
    const sendBgIndex = roundTripped.findIndex(
      (rule) => rule.command === "composer.sendBackground",
    );
    const sendNextIndex = roundTripped.findIndex(
      (rule) => rule.command === "composer.sendAndNextThread",
    );
    expect(modShiftSteerIndex).toBeGreaterThan(sendAltIndex);
    expect(modShiftSteerIndex).toBeGreaterThan(sendBgIndex);
    expect(modShiftSteerIndex).toBeGreaterThan(sendNextIndex);
    expect(ctrlEnterSteerIndex).toBeGreaterThan(modShiftSteerIndex);

    // Moving default `ctrl+enter` steer before `composer.send*` (including startup late-default
    // backfill order) must fall back so non-Mac `composerRequiresModifier: false` precedence holds.
    const defaultCtrlEnterSteer = defaultSteerRules.find((rule) => rule.key === "ctrl+enter")!;
    const migratedCtrlEnterSteer = compileResolvedKeybindingsConfig([
      defaultCtrlEnterSteer,
      ...DEFAULT_KEYBINDINGS.filter((rule) => rule !== defaultCtrlEnterSteer),
    ]);
    expect(extractKeybindingOverrides(migratedCtrlEnterSteer)).toBe(migratedCtrlEnterSteer);

    const defaultWithoutCtrlEnterSteer = DEFAULT_KEYBINDINGS.filter(
      (rule) => rule !== defaultCtrlEnterSteer,
    );
    const defaultModShiftSteerIndex = defaultWithoutCtrlEnterSteer.findIndex(
      (rule) => rule.command === "thread.steerQueuedMessage",
    );
    const ctrlEnterBeforeSend = compileResolvedKeybindingsConfig([
      ...defaultWithoutCtrlEnterSteer.slice(0, defaultModShiftSteerIndex + 1),
      defaultCtrlEnterSteer,
      ...defaultWithoutCtrlEnterSteer.slice(defaultModShiftSteerIndex + 1),
    ]);
    expect(extractKeybindingOverrides(ctrlEnterBeforeSend)).toBe(ctrlEnterBeforeSend);

    // Re-declaring `composer.sendAlternate` after default `ctrl+enter` steer must also fall back
    // because `mod+enter` collides with `ctrl+enter` on non-Mac when `composerRequiresModifier` is false.
    const sendAltAfterCtrlEnterSteer = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        {
          key: "mod+enter",
          command: "composer.sendAlternate",
          when: "composerFocus && turnRunning",
        },
      ]),
    );
    expect(extractKeybindingOverrides(sendAltAfterCtrlEnterSteer)).toBe(sendAltAfterCtrlEnterSteer);

    // `composer.sendAndNextThread` transforms `mod+enter` -> `mod+shift+enter` when
    // `composerRequiresModifier` is true and stays `mod+enter` when false.
    const defaultSendNext = DEFAULT_RESOLVED_KEYBINDINGS.find(
      (rule): rule is ResolvedKeybindingChordRule =>
        isKeybindingChordRule(rule) && rule.command === "composer.sendAndNextThread",
    )!;
    expect(resolveShortcutForComposerModifier(defaultSendNext, false)).toEqual(
      defaultSendNext.shortcut,
    );
    expect(resolveShortcutForComposerModifier(defaultSendNext, true)).toEqual({
      ...defaultSendNext.shortcut,
      shiftKey: true,
    });

    // Re-declaring `composer.sendAndNextThread` after a custom `mod+shift+enter` rule must fall
    // back to the full list because re-merging would invert precedence under `composerRequiresModifier`.
    const sendNextAfterShiftedOverride = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+shift+enter", command: "script.shifted.run" },
        {
          key: "mod+enter",
          command: "composer.sendAndNextThread",
          when: "composerFocus && !draftThreadRoute && !turnRunning",
        },
      ]),
    );
    expect(extractKeybindingOverrides(sendNextAfterShiftedOverride)).toBe(
      sendNextAfterShiftedOverride,
    );

    // Even alongside an unrelated override, reordered default steer rules must still trigger fallback.
    const reorderedSteerWithOtherOverride = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+alt+y", command: "terminal.toggle" },
        ...defaultSteerRules,
      ]),
    );
    expect(extractKeybindingOverrides(reorderedSteerWithOtherOverride)).toBe(
      reorderedSteerWithOtherOverride,
    );

    // Re-declaring only `mod+shift+enter` drops the `ctrl+enter` default, so it compacts to a single
    // override whose merge preserves the reordered `mod+shift+enter` precedence and omits `ctrl+enter`.
    const singleModShiftSteer = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+shift+enter", command: "thread.steerQueuedMessage", when: "!terminalFocus" },
      ]),
    );
    const compactSingleModShiftSteer = extractKeybindingOverrides(singleModShiftSteer);
    expect(compactSingleModShiftSteer).toHaveLength(1);
    expect(compactSingleModShiftSteer[0]?.command).toBe("thread.steerQueuedMessage");
    expect(mergeWithDefaultKeybindings(compactSingleModShiftSteer)).toEqual(singleModShiftSteer);

    // A custom steer shortcut still compacts to a single override while preserving both modes.
    const customSteer = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+alt+enter", command: "thread.steerQueuedMessage", when: "!terminalFocus" },
      ]),
    );
    const compactCustomSteer = extractKeybindingOverrides(customSteer);
    expect(compactCustomSteer).toHaveLength(1);
    expect(compactCustomSteer[0]?.command).toBe("thread.steerQueuedMessage");
    expect(mergeWithDefaultKeybindings(compactCustomSteer)).toEqual(customSteer);

    // A custom steer `when` clause on `mod+shift+enter` also compacts cleanly and keeps steer last.
    const customSteerWhen = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+shift+enter", command: "thread.steerQueuedMessage", when: "composerFocus" },
      ]),
    );
    const compactCustomSteerWhen = extractKeybindingOverrides(customSteerWhen);
    expect(compactCustomSteerWhen).toHaveLength(1);
    expect(mergeWithDefaultKeybindings(compactCustomSteerWhen)).toEqual(customSteerWhen);
  });

  it("falls back to the full list when re-merging would reorder rules matched by one event across distinct keys", () => {
    const reorderedNavigationBack = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+ü", command: "script.build.run" },
        { key: "mod+[", command: "navigation.back", when: "!terminalFocus" },
      ]),
    );
    const extractedNavigationBack = extractKeybindingOverrides(reorderedNavigationBack);
    expect(extractedNavigationBack).toBe(reorderedNavigationBack);
    const mergedNavigationBack = mergeWithDefaultKeybindings(extractedNavigationBack);
    expect(mergedNavigationBack).toEqual(reorderedNavigationBack);

    const germanBracketEvent = {
      key: "ü",
      code: "BracketLeft",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };
    expect(
      mergedNavigationBack
        .filter(isKeybindingChordRule)
        .filter((rule) => matchesKeybindingShortcut(germanBracketEvent, rule.shortcut, "MacIntel"))
        .map((rule) => rule.command),
    ).toEqual(["script.build.run", "navigation.back"]);

    const reorderedUsageDay = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+shift+!", command: "sidebar.toggle" },
        { key: "mod+shift+1", command: "usage.period.day", when: "usagePageOpen" },
      ]),
    );
    const extractedUsageDay = extractKeybindingOverrides(reorderedUsageDay);
    expect(extractedUsageDay).toBe(reorderedUsageDay);
    const mergedUsageDay = mergeWithDefaultKeybindings(extractedUsageDay);
    expect(mergedUsageDay).toEqual(reorderedUsageDay);

    const shiftedDigitOneEvent = {
      key: "!",
      code: "Digit1",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
    };
    expect(
      mergedUsageDay
        .filter(isKeybindingChordRule)
        .filter((rule) =>
          matchesKeybindingShortcut(shiftedDigitOneEvent, rule.shortcut, "MacIntel"),
        )
        .map((rule) => rule.command),
    ).toEqual(["sidebar.toggle", "usage.period.day"]);

    // Standard overrides without re-declaring defaults after them still compact cleanly.
    const standardScriptOverride = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([{ key: "mod+ü", command: "script.build.run" }]),
    );
    const compactScriptOverride = extractKeybindingOverrides(standardScriptOverride);
    expect(compactScriptOverride.map((rule) => rule.command)).toEqual(["script.build.run"]);
    expect(mergeWithDefaultKeybindings(compactScriptOverride)).toEqual(standardScriptOverride);

    const standardSidebarOverride = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([{ key: "mod+shift+!", command: "sidebar.toggle" }]),
    );
    const compactSidebarOverride = extractKeybindingOverrides(standardSidebarOverride);
    expect(compactSidebarOverride.map((rule) => rule.command)).toEqual(["sidebar.toggle"]);
    expect(mergeWithDefaultKeybindings(compactSidebarOverride)).toEqual(standardSidebarOverride);
  });
});

const chord = (value: string) => parseKeybindingShortcut(value)!;
const pressing = (value: string) => {
  const target = chord(value);
  return (step: ReturnType<typeof chord>) => JSON.stringify(step) === JSON.stringify(target);
};

describe("advanceKeySequence", () => {
  const candidates = [
    { command: "chat.new", steps: [chord("ctrl+space"), chord("n")] },
    { command: "filePicker.toggle", steps: [chord("ctrl+space"), chord("f")] },
    { command: "projectSearch.toggle", steps: [chord("ctrl+space"), chord("g"), chord("g")] },
  ];

  it("ignores a key that starts no sequence", () => {
    expect(advanceKeySequence(candidates, 0, pressing("ctrl+k"))).toEqual({ kind: "ignored" });
  });

  it("arms on a first step and completes on the last", () => {
    const armed = advanceKeySequence(candidates, 0, pressing("ctrl+space"));
    expect(armed.kind).toBe("armed");
    if (armed.kind !== "armed") return;
    expect(advanceKeySequence(armed.candidates, 1, pressing("f"))).toEqual({
      kind: "completed",
      candidate: candidates[1],
    });
  });

  it("cancels on a key no armed sequence continues with", () => {
    expect(advanceKeySequence(candidates, 1, pressing("x"))).toEqual({ kind: "cancelled" });
  });

  it("waits for the longer sequence when one is the start of another", () => {
    const overlapping = [
      { command: "chat.new", steps: [chord("ctrl+x"), chord("g")] },
      { command: "projectSearch.toggle", steps: [chord("ctrl+x"), chord("g"), chord("g")] },
    ];
    const armed = advanceKeySequence(overlapping, 1, pressing("g"));
    expect(armed).toEqual({ kind: "armed", candidates: [overlapping[1]] });
  });

  it("lets the last rule win between identical sequences", () => {
    const duplicate = [
      { command: "chat.new", steps: [chord("ctrl+x"), chord("n")] },
      { command: "chat.newLocal", steps: [chord("ctrl+x"), chord("n")] },
    ];
    expect(advanceKeySequence(duplicate, 1, pressing("n"))).toEqual({
      kind: "completed",
      candidate: duplicate[1],
    });
  });
});

describe("compileResolvedKeybindingRule", () => {
  it("compiles an array key into a sequence that keeps the leader step", () => {
    expect(
      compileResolvedKeybindingRule({ key: ["leader", "f"], command: "filePicker.toggle" }),
    ).toEqual({ command: "filePicker.toggle", sequence: ["leader", chord("f")] });
  });

  it("rejects a sequence bound to the leader itself", () => {
    expect(compileResolvedKeybindingRule({ key: ["ctrl+x", "l"], command: "leader" })).toBeNull();
  });
});

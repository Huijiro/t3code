import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@t3tools/shared/keybindings";
import type { Key } from "tui";
import { describe, expect, it } from "vite-plus/test";

import { createKeymap, type KeyOutcome } from "./keymap.ts";

const key = (text: string, modifiers: Partial<Pick<Key, "ctrl" | "alt" | "shift">> = {}): Key => ({
  name: "char",
  text,
  base: text === " " ? "space" : text.toLowerCase(),
  event: "press",
  ctrl: false,
  alt: false,
  shift: false,
  alone: false,
  ...modifiers,
});

const nowhere = {
  composerFocus: false,
  transcriptFocus: false,
  sidebarFocus: false,
  vimNormal: false,
  vimInsert: false,
  tiles: false,
  vim: false,
};
const composer = { ...nowhere, composerFocus: true };
const sidebar = { ...nowhere, sidebarFocus: true };
const transcript = { ...nowhere, transcriptFocus: true };

/** Presses keys in order and returns the last outcome. */
function press(keymap: ReturnType<typeof createKeymap>, context: typeof composer, keys: Key[]) {
  let outcome: KeyOutcome = { kind: "none" };
  let pressed = 0;
  for (const next of keys) {
    outcome =
      outcome.kind === "armed"
        ? keymap.continue(next, outcome.candidates, pressed)
        : keymap.press(next, context);
    pressed = outcome.kind === "armed" ? pressed + 1 : 0;
  }
  return outcome;
}

describe("keymap", () => {
  it("space leads outside the composer and types inside it; ctrl+space leads everywhere", () => {
    const keymap = createKeymap(null);
    expect(press(keymap, sidebar, [key(" "), key("s")])).toEqual({
      kind: "run",
      command: "thread.settle",
    });
    expect(press(keymap, composer, [key(" ")])).toEqual({ kind: "none" });
    expect(press(keymap, composer, [key(" ", { ctrl: true }), key("s")])).toEqual({
      kind: "run",
      command: "thread.settle",
    });
    // Hints name the leader that works where the focus is.
    expect(keymap.label("tui.draftSettings", sidebar)).toBe("space o");
    expect(keymap.label("tui.draftSettings", composer)).toBe("ctrl+space o");
  });

  it("rules in keybindings.json that name tui win; web's own defaults never apply", () => {
    const server = [
      ...DEFAULT_RESOLVED_KEYBINDINGS,
      ...compileResolvedKeybindingsConfig([
        { key: "ctrl+g", command: "leader", when: "tui" },
        { key: ["leader", "s"], command: "thread.pin", when: "tui" },
      ]),
    ];
    const keymap = createKeymap(server);
    expect(press(keymap, composer, [key("g", { ctrl: true }), key("s")])).toEqual({
      kind: "run",
      command: "thread.pin",
    });
    expect(press(keymap, composer, [key("b", { ctrl: true })])).toEqual({ kind: "none" });
  });

  it("j/k scroll, J/K step by entry, both rebind, and vim in Tiles takes h/j/k/l", () => {
    const keymap = createKeymap(
      compileResolvedKeybindingsConfig([
        { key: "n", command: "tui.entry.next", when: "tui && transcriptFocus" },
      ]),
    );
    const run = (command: string) => ({ kind: "run", command });
    expect(press(keymap, transcript, [key("n")])).toEqual(run("tui.entry.next"));
    expect(press(keymap, transcript, [key("j")])).toEqual(run("tui.transcript.lineDown"));
    expect(press(keymap, transcript, [key("J")])).toEqual(run("tui.entry.next"));
    expect(press(keymap, transcript, [key("G")])).toEqual(run("tui.entry.last"));
    expect(keymap.label("tui.entry.next", transcript)).toBe("n");
    const tiles = { ...transcript, tiles: true, vim: true };
    expect(press(keymap, tiles, [key("j")])).toEqual(run("tui.tile.down"));
    expect(keymap.label("tui.transcript.lineUp", tiles)).toBe("↑");
    expect(keymap.label("tui.entry.previous", tiles)).toBe("K");
    expect(press(keymap, { ...tiles, vim: false }, [key("j", { alt: true })])).toEqual(
      run("tui.tile.down"),
    );
  });
});

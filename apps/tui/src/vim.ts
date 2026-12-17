import type { Key } from "tui";

export interface Vim {
  mode: "insert" | "normal";
  /** An operator or prefix waiting for its second key: `dd`, `cw`, `gg`. */
  pending: "d" | "c" | "g" | null;
}

/** What the composer's text field does with a key, as its own Field would. */
export interface VimEditor {
  edit(key: Key): boolean;
  /** The text from the cursor to the end. */
  after(): string;
  /** Removes this many characters after the cursor, in one change. */
  cut(length: number): void;
  submit(): void;
  clear(): void;
}

export const createVim = (): Vim => ({ mode: "insert", pending: null });

const press = (name: Key["name"], modifiers: Partial<Pick<Key, "ctrl" | "alt">> = {}): Key => ({
  name,
  text: "",
  base: name,
  event: "press",
  ctrl: false,
  alt: false,
  shift: false,
  alone: true,
  ...modifiers,
});

const MOTIONS: Record<string, Key> = {
  h: press("left"),
  l: press("right"),
  j: press("down"),
  k: press("up"),
  w: press("right", { ctrl: true }),
  e: press("right", { ctrl: true }),
  b: press("left", { ctrl: true }),
  "0": press("home"),
  "^": press("home"),
  $: press("end"),
};

const DELETE_WORD: Key = { ...press("char", { alt: true }), text: "d", base: "d" };

/** Far enough for any composer: it holds at most a few screens of text. */
const ALL_ROWS = 200;

/**
 * Esc and the key after it, typed fast, read as Alt+key. In insert mode that is Esc, then the
 * key in normal mode, as Vim in a terminal does.
 */
export function splitsEscape(vim: Vim, key: Key) {
  return (
    vim.mode === "insert" && key.alt && !key.ctrl && key.name === "char" && /^\S$/.test(key.text)
  );
}

/**
 * A key in normal mode. True when vim used it; false for keys the app should still see, such
 * as space for the leader, Esc, and anything held with Ctrl or Alt.
 */
export function normalKey(vim: Vim, key: Key, editor: VimEditor): boolean {
  const pending = vim.pending;
  vim.pending = null;
  if (key.ctrl || key.alt) return false;
  if (key.name === "enter") {
    editor.submit();
    return true;
  }
  if (key.name !== "char") return false;
  const char = key.text;
  if (char === " ") return false;
  const insert = (...keys: Key[]) => {
    for (const each of keys) editor.edit(each);
    vim.mode = "insert";
    return true;
  };

  if (pending === "d" || pending === "c") {
    if (char === pending) {
      editor.clear();
      return pending === "c" ? insert() : true;
    }
    if (pending === "d" && char === "w") {
      // The word and the blanks after it, as Vim's `dw`; `cw` and `de` stop at the word's end.
      editor.cut(
        /^([\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)?[ \t]*/u.exec(editor.after())?.[0].length ?? 0,
      );
      return true;
    }
    if (char === "w" || char === "e") {
      editor.edit(DELETE_WORD);
      return pending === "c" ? insert() : true;
    }
    if (char === "b") {
      editor.edit(press("backspace", { ctrl: true }));
      return pending === "c" ? insert() : true;
    }
    return true;
  }
  if (pending === "g") {
    if (char === "g") for (let row = 0; row < ALL_ROWS && editor.edit(press("up")); row++);
    return true;
  }

  const motion = MOTIONS[char];
  if (motion) {
    editor.edit(motion);
    return true;
  }
  switch (char) {
    case "i":
      return insert();
    case "a":
      return insert(press("right"));
    case "I":
      return insert(press("home"));
    case "A":
      return insert(press("end"));
    case "o":
      return insert(press("end"), press("newline"));
    case "x":
      editor.edit(press("delete"));
      return true;
    case "X":
      editor.edit(press("backspace"));
      return true;
    case "S":
      editor.clear();
      return insert();
    case "C":
    case "D": {
      const after = editor.after();
      const lineEnd = after.indexOf("\n");
      editor.cut(lineEnd === -1 ? after.length : lineEnd);
      return char === "C" ? insert() : true;
    }
    case "G":
      for (let row = 0; row < ALL_ROWS && editor.edit(press("down")); row++);
      return true;
    case "d":
    case "c":
    case "g":
      vim.pending = char;
      return true;
    default:
      // Normal mode never types.
      return true;
  }
}

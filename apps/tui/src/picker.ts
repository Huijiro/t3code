import { t } from "gt-i18n";
import { center, Dialog, type Frame, type Key, matchesShortcut, paint, text, truncate } from "tui";

import { drawHints, drawSpread, surface } from "./look.ts";

export interface PickerItem {
  readonly value: string;
  readonly label: string;
  readonly detail?: string;
  /** A heading the item is listed under, such as its provider. */
  readonly group?: string;
  /** Why it can't be picked; it still shows, dimmed. */
  readonly unavailable?: string;
}

export interface Picker {
  readonly title: string;
  items: ReadonlyArray<PickerItem>;
  readonly onPick: (value: string) => void;
  /** ←/→ on an item, for pickers whose items hold a value to step through. */
  readonly cycle?: (value: string, step: 1 | -1) => void;
  /** Tab on an item, for pickers with a second level. */
  readonly tab?: { readonly hint: string; readonly run: (value: string) => void };
  /** Offers the typed text itself as the first item, for pickers that take a new name. */
  readonly create?: {
    readonly label: (text: string) => string;
    readonly run: (text: string) => void;
  };
  filter: string;
  index: number;
  /** The first list row shown; the list scrolls only as far as the highlight needs. */
  top?: number;
}

export function openPicker(
  title: string,
  items: ReadonlyArray<PickerItem>,
  onPick: (value: string) => void,
  selected?: string,
  extra?: Pick<Picker, "cycle" | "tab" | "create"> & { readonly filter?: string },
): Picker {
  const index = Math.max(
    0,
    items.findIndex((item) => item.value === selected),
  );
  return { title, items, onPick, index, ...extra, filter: extra?.filter ?? "" };
}

const CREATE = "\u0000create";

const matches = (picker: Picker) => {
  const words = picker.filter.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = picker.items.filter((item) => {
    const haystack = `${item.group ?? ""} ${item.label} ${item.detail ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  const typed = picker.filter.trim();
  // Below any matches, so typing part of an action's name still picks the action.
  return picker.create && typed
    ? [...shown, { value: CREATE, label: picker.create.label(typed) }]
    : shown;
};

/** Type to filter, ↑/↓ to move, Enter picks, Esc closes. Every key is the picker's while open. */
export function pickerKeys(picker: Picker, key: Key, close: () => void): boolean {
  const shown = matches(picker);
  if (matchesShortcut(key, "escape")) close();
  else if (matchesShortcut(key, "up") || matchesShortcut(key, "ctrl+p")) {
    picker.index = Math.max(0, picker.index - 1);
  } else if (matchesShortcut(key, "down") || matchesShortcut(key, "ctrl+n")) {
    picker.index = Math.min(shown.length - 1, picker.index + 1);
  } else if (matchesShortcut(key, "pageup")) {
    picker.index = Math.max(0, picker.index - 10);
  } else if (matchesShortcut(key, "pagedown")) {
    picker.index = Math.min(shown.length - 1, picker.index + 10);
  } else if (matchesShortcut(key, "home")) {
    picker.index = 0;
  } else if (matchesShortcut(key, "end")) {
    picker.index = shown.length - 1;
  } else if (picker.cycle && (matchesShortcut(key, "left") || matchesShortcut(key, "right"))) {
    const item = shown[picker.index];
    if (item) picker.cycle(item.value, matchesShortcut(key, "left") ? -1 : 1);
  } else if (picker.tab && matchesShortcut(key, "tab")) {
    const item = shown[picker.index];
    if (item && !item.unavailable) picker.tab.run(item.value);
  } else if (matchesShortcut(key, "enter")) {
    const item = shown[picker.index];
    if (item && !item.unavailable) {
      close();
      if (item.value === CREATE) picker.create?.run(picker.filter.trim());
      else picker.onPick(item.value);
    }
  } else if (matchesShortcut(key, "backspace")) {
    picker.filter = picker.filter.slice(0, -1);
    picker.index = 0;
  } else if (matchesShortcut(key, "ctrl+u")) {
    picker.filter = "";
    picker.index = 0;
  } else if (matchesShortcut(key, "ctrl+w") || matchesShortcut(key, "ctrl+backspace")) {
    picker.filter = picker.filter.replace(/\S*\s*$/, "");
    picker.index = 0;
  } else if (key.name === "char" && !key.ctrl && !key.alt) {
    picker.filter += key.text;
    picker.index = 0;
  } else if (key.name === "paste") {
    picker.filter += key.text.replace(/\s+/g, " ");
    picker.index = 0;
  }
  return true;
}

type Row =
  | { readonly kind: "heading"; readonly label: string }
  | { readonly kind: "item"; readonly item: PickerItem; readonly index: number };

/** The shown items with a heading row before each group, as the list draws them. */
function rowsOf(shown: ReadonlyArray<PickerItem>): Row[] {
  const rows: Row[] = [];
  let group: string | undefined;
  shown.forEach((item, index) => {
    if (item.group !== undefined && item.group !== group) {
      rows.push({ kind: "heading", label: item.group });
    }
    group = item.group;
    rows.push({ kind: "item", item, index });
  });
  return rows;
}

/** Where the list starts so the highlighted row shows, with its heading when it's the first. */
function scrollTop(picker: Picker, rows: ReadonlyArray<Row>, height: number) {
  const at = rows.findIndex((row) => row.kind === "item" && row.index === picker.index);
  if (at < 0) return 0;
  const wanted = rows[at - 1]?.kind === "heading" ? at - 1 : at;
  picker.top = Math.min(picker.top ?? 0, wanted);
  if (at >= picker.top + height) picker.top = at - height + 1;
  picker.top = Math.max(0, Math.min(picker.top, Math.max(0, rows.length - height)));
  return picker.top;
}

export function drawPicker(frame: Frame, picker: Picker, close: () => void) {
  const shown = matches(picker);
  const rows = rowsOf(shown);
  const columns = Math.min(84, frame.rect.columns - 4);
  const height = Math.min(rows.length + 5, Math.max(8, frame.rect.rows - 6));
  Dialog.Root(
    frame,
    {
      id: "picker",
      open: true,
      title: picker.title,
      onOpenChange: (open) => {
        if (!open) close();
      },
      keys: (key) => pickerKeys(picker, key, close),
    },
    (root) =>
      Dialog.Content(root, center(frame.rect, columns, height), (content) => {
        const rect = { ...content.rect, x: content.rect.x + 1, columns: content.rect.columns - 2 };
        // Dialogs are raised: text keeps the surface under it.
        const on = surface(frame) ?? {};
        const muted = { ...on, ...frame.theme.muted };
        const count = picker.items.length > 0 ? `${shown.length}/${picker.items.length}` : "";
        drawSpread(
          frame,
          rect,
          rect.y,
          picker.filter ? `› ${picker.filter}▏` : "› ▏",
          { ...on, ...frame.theme.primary },
          count,
          muted,
        );
        if (!picker.filter) text(frame, rect.x + 3, rect.y, t`type to search`, muted);
        text(frame, rect.x, rect.y + 1, "─".repeat(rect.columns), muted);
        const listRows = rect.rows - 3;
        const top = scrollTop(picker, rows, listRows);
        rows.slice(top, top + listRows).forEach((row, offset) => {
          const y = rect.y + 2 + offset;
          if (row.kind === "heading") {
            text(frame, rect.x, y, truncate(row.label.toUpperCase(), rect.columns), muted);
            return;
          }
          const { item } = row;
          const selected = row.index === picker.index;
          const line = { ...rect, y, rows: 1 };
          if (selected) paint(frame, line, frame.theme.selection);
          drawSpread(
            frame,
            { ...line, x: line.x + 1, columns: line.columns - 2 },
            y,
            item.label,
            item.unavailable
              ? { ...on, ...frame.theme.disabled }
              : selected
                ? { ...frame.theme.selection, bold: true }
                : on,
            item.unavailable ?? item.detail ?? "",
            selected ? { ...frame.theme.selection, dim: true } : muted,
          );
          if (selected)
            text(frame, rect.x, y, "▌", { ...frame.theme.selection, ...frame.theme.primary });
        });
        if (shown.length === 0) text(frame, rect.x + 1, rect.y + 2, t`Nothing matches.`, muted);
        if (rows.length > listRows) {
          const position = Math.round((top / Math.max(1, rows.length - listRows)) * 100);
          text(
            frame,
            rect.x + rect.columns - 5,
            rect.y + rect.rows - 1,
            `${position}%`.padStart(4),
            muted,
          );
        }
        drawHints(
          frame,
          rect.x,
          rect.y + rect.rows - 1,
          rect.columns - 6,
          [
            ["↑↓", t({ context: "key hint, verb: moves the selection" })`move`],
            ...(picker.cycle
              ? ([["←→", t({ context: "key hint, verb: changes the value" })`change`]] as const)
              : []),
            ...(picker.tab ? ([["tab", picker.tab.hint]] as const) : []),
            ["enter", t({ context: "key hint, verb: chooses the item" })`pick`],
            ["esc", t({ context: "key hint, verb: closes the dialog" })`close`],
          ],
          on,
        );
      }),
  );
}

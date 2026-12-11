import { center, Dialog, type Frame, type Key, matchesShortcut, text, truncate } from "tui";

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
  } else if (key.name === "char" && !key.ctrl && !key.alt) {
    picker.filter += key.text;
    picker.index = 0;
  } else if (key.name === "paste") {
    picker.filter += key.text.replace(/\s+/g, " ");
    picker.index = 0;
  }
  return true;
}

export function drawPicker(frame: Frame, picker: Picker, close: () => void) {
  const columns = Math.min(80, frame.rect.columns - 4);
  const rows = Math.min(24, frame.rect.rows - 2);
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
      Dialog.Content(root, center(frame.rect, columns, rows), (content) => {
        const rect = { ...content.rect, x: content.rect.x + 1, columns: content.rect.columns - 2 };
        const muted = frame.theme.muted;
        text(frame, rect.x, rect.y, `› ${picker.filter}▏`, frame.theme.primary);
        const shown = matches(picker);
        const listRows = rect.rows - 2;
        const top = Math.max(0, Math.min(picker.index - listRows + 1, shown.length - listRows));
        const first = Math.max(0, Math.min(top, picker.index));
        let y = rect.y + 1;
        let lastGroup: string | undefined;
        for (let i = first; i < shown.length && y < rect.y + rect.rows - 1; i++) {
          const item = shown[i]!;
          if (item.group !== undefined && item.group !== lastGroup && y < rect.y + rect.rows - 2) {
            text(frame, rect.x, y++, truncate(item.group, rect.columns), frame.theme.heading);
          }
          lastGroup = item.group;
          const selected = i === picker.index;
          const detail = item.unavailable ?? item.detail;
          const label = truncate(
            `${selected ? "›" : " "} ${item.label}${detail ? `  ${detail}` : ""}`,
            rect.columns,
          );
          text(
            frame,
            rect.x,
            y++,
            label,
            item.unavailable ? frame.theme.disabled : selected ? { inverse: true } : {},
          );
        }
        if (shown.length === 0) text(frame, rect.x, y, "Nothing matches.", muted);
        text(
          frame,
          rect.x,
          rect.y + rect.rows - 1,
          truncate(
            [
              "type to filter · ↑↓ move",
              ...(picker.cycle ? ["←→ change"] : []),
              ...(picker.tab ? [`tab ${picker.tab.hint}`] : []),
              "enter picks · esc closes",
            ].join(" · "),
            rect.columns,
          ),
          muted,
        );
      }),
  );
}

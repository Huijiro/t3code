// PROTOTYPE for Huijiro/t3code#14, throwaway: three layout and keyboard models over the spike's live data.
//   node src/prototype-layout.ts --variant A|B|C [--mouse on|off] [--model devReplay/showcase]
// F2 cycles variants live. Mouse capture is fixed at launch (each variant has its own default).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { MessageId, type ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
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
} from "tui";

import { createAtomView } from "./atomBridge.ts";
import {
  environmentStatusAtom,
  feedKey,
  interruptTurn,
  startTurn,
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

type Variant = "A" | "B" | "C";
const VARIANTS: Record<Variant, { name: string; mouse: boolean }> = {
  A: { name: "Panes · sidebar + side-by-side, modeless", mouse: true },
  B: { name: "Focus · one thread + tabs, palette-first", mouse: false },
  C: { name: "Tiles · grid of threads, modal (vim)", mouse: true },
};
const startVariant = (["A", "B", "C"] as const).find((v) => v === arg("--variant")) ?? "A";
const mouse = arg("--mouse") ? arg("--mouse") === "on" : VARIANTS[startVariant].mouse;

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
  variant: startVariant as Variant,
  /** Threads the user has open: A's right pane is open[1]; B's tabs; C's tiles. */
  open: [] as string[],
  active: 0,
  drafts: new Map<string, string>(),
  notice: "",
  palette: false,
  query: "",
  paletteIndex: 0,
  /** C only. */
  mode: "normal" as "normal" | "insert",
  zoom: false,
  /** A only: the right pane, like web's secondary thread panel. */
  beside: null as string | null,
};
const scrollApis = new Map<string, { offset: () => number; scrollTo: (n: number) => boolean }>();

const keyOf = (row: ThreadRow) => feedKey(row.environmentId, row.threadId);
const rowsNow = () => registry.get(threadRowsAtom);
const rowByKey = (key: string | undefined) => rowsNow().find((row) => keyOf(row) === key);
const activeKey = () => state.open[state.active];

function openThread(key: string) {
  const at = state.open.indexOf(key);
  if (at === -1) {
    state.open.push(key);
    state.active = state.open.length - 1;
  } else state.active = at;
}

function closeActive() {
  if (state.open.length <= 1) return;
  state.open.splice(state.active, 1);
  state.active = Math.min(state.active, state.open.length - 1);
}

async function send(row: ThreadRow, message: string) {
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
      runtimeMode: row.runtimeMode,
      interactionMode: row.interactionMode,
      ...(modelOverride ? { modelSelection: modelOverride } : {}),
    },
  });
  if (result._tag !== "Success") state.notice = `Send failed: ${String(result.cause)}`;
  redrawApp();
}

async function interrupt(key: string | undefined) {
  const row = rowByKey(key);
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
  switch (entry.type) {
    case "message": {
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
      break;
    }
    case "activity-group":
      source = entry.activities.map((a) => `${a.summary}\u0000${a.status}`).join("\u0001");
      layout = () => [
        ...entry.activities.map((activity): Line => [
          { text: `${activity.live ? "◌" : "·"} ${truncate(activity.summary, columns - 2)}`, style: muted },
        ]),
        [],
      ];
      break;
    default:
      source = entry.type;
      layout = () => [[{ text: `[${entry.type}]`, style: muted }], []];
  }
  const cached = layoutCache.get(entry.id);
  if (cached && cached.source === source && cached.columns === columns) return cached.lines;
  const lines = layout();
  layoutCache.set(entry.id, { source, columns, lines });
  return lines;
}

function transcript(frame: Frame, rect: Rect, key: string | undefined, focusable = true) {
  const feed = key ? atoms.get(threadFeedAtom(key)) : null;
  const lines: Line[] = [];
  if (feed) {
    for (const entry of feed.entries) lines.push(...entryLines(frame, entry, rect.columns - 1));
    if (feed.entries.length === 0)
      lines.push([{ text: `Thread ${feed.status}…`, style: frame.styles.style(frame.theme.muted) }]);
  }
  const id = `feed:${state.variant}:${key ?? ""}`;
  ScrollArea.Root(
    frame,
    { id, label: "Transcript", total: lines.length, stickToEnd: true, focusable },
    (area) => {
      scrollApis.set(id, area.api);
      ScrollArea.Viewport(area, rect, (viewport) =>
        drawLines(frame, viewport.rect, lines, viewport.api.offset()),
      );
    },
  );
  return id;
}

function scrollActive(id: string, by: number) {
  const api = scrollApis.get(id);
  if (api) api.scrollTo(Math.max(0, api.offset() + by));
}

function composer(frame: Frame, rect: Rect, key: string | undefined, id: string, autoFocus = false) {
  const row = rowByKey(key);
  Textarea.Root(
    frame,
    {
      id,
      label: "Message",
      autoFocus,
      value: (key && state.drafts.get(key)) ?? "",
      placeholder: row ? `Message ${row.title}` : "No thread",
      onValueChange: (value) => {
        if (key) state.drafts.set(key, value);
      },
      onSubmit: (value) => {
        if (!row || !key || !value.trim()) return;
        state.drafts.set(key, "");
        void send(row, value.trim());
        frame.redraw();
      },
    },
    (root) => {
      text(frame, rect.x, rect.y, "❯", frame.theme.primary);
      Textarea.Field(root, { ...rect, x: rect.x + 2, columns: rect.columns - 2 });
    },
  );
}

function threadColumn(frame: Frame, rect: Rect, key: string | undefined, side: string, focused: boolean) {
  const row = rowByKey(key);
  const [title, body, rule, input] = cut(rect, "rows", [1, -1, 1, 3]);
  text(
    frame,
    rect.x,
    title.y,
    truncate(`${badge(row)}${row?.title ?? "—"} · ${row?.project ?? ""}`, rect.columns),
    focused ? frame.theme.heading : frame.theme.muted,
  );
  transcript(frame, body, key);
  text(frame, rect.x, rule.y, "─".repeat(rect.columns), frame.theme.muted);
  composer(frame, input, key, `composer:${side}`, side === "left");
}

// A: thread list always visible; ctrl+b pins the current thread into a right pane (web's right panel).
function variantA(frame: Frame, body: Rect, rows: ReadonlyArray<ThreadRow>) {
  const selected = activeKey();
  const [sidebar, left, right] = state.beside
    ? cut(body, "columns", [Math.min(34, Math.floor(body.columns / 4)), -1, -1], 1)
    : [...cut(body, "columns", [Math.min(34, Math.floor(body.columns / 4)), -1], 1), null];
  const focused = app.focused();
  threadColumn(frame, left, selected, "left", focused.includes("left") || focused.startsWith("feed"));
  if (right) threadColumn(frame, right, state.beside ?? undefined, "right", focused.includes("right"));
  Listbox.Root(
    frame,
    {
      id: "threads",
      label: "Threads",
      activation: "automatic",
      items: rows.map((row) => ({
        value: keyOf(row),
        label: truncate(`${badge(row)}${row.title}`, sidebar.columns - 2),
      })),
      ...(selected ? { value: selected } : {}),
      onValueChange: (value) => {
        state.open[0] = value;
        state.active = 0;
      },
    },
    (list) => Listbox.Content(list, sidebar),
  );
  return "tab/shift+tab cycles panes · alt+1 list · alt+2 left · alt+3 right · ctrl+b pin beside · ctrl+k/ctrl+p palette";
}

// B: one thread, full width; open threads are tabs, everything else is behind ctrl+k.
function variantB(frame: Frame, body: Rect, rows: ReadonlyArray<ThreadRow>) {
  const [tabs, , main, rule, input] = cut(body, "rows", [1, 1, -1, 1, 3]);
  let x = tabs.x;
  state.open.forEach((key, i) => {
    const row = rowByKey(key);
    const label = ` ${i + 1} ${badge(row)}${truncate(row?.title ?? "?", 22)} `;
    text(frame, x, tabs.y, label, i === state.active ? { inverse: true, bold: true } : frame.theme.muted);
    x += label.length + 1;
  });
  const elsewhere = rows.filter((row) => !state.open.includes(keyOf(row)));
  const busy = elsewhere.filter((row) => row.running).length;
  const waiting = elsewhere.filter((row) => row.waiting).length;
  const summary = `others: ${busy} running · ${waiting} waiting`;
  text(frame, body.x + body.columns - summary.length - 1, tabs.y, summary, waiting ? frame.theme.primary : frame.theme.muted);
  const inner = { ...main, x: main.x + 2, columns: main.columns - 4 };
  bScroll = transcript(frame, inner, activeKey(), false);
  text(frame, body.x, rule.y, "─".repeat(body.columns), frame.theme.muted);
  composer(frame, { ...input, x: input.x + 2, columns: input.columns - 4 }, activeKey(), "composer:main", true);
  return "ctrl+k or ctrl+p jump/actions · alt+1..9 tab · ctrl+w close tab · pgup/pgdn scroll · mouse off: select text natively";
}
let bScroll = "";

// C: up to four threads tiled; normal mode moves between tiles, i composes into the focused one.
function variantC(frame: Frame, body: Rect) {
  const [grid, rule, input] = cut(body, "rows", [-1, 1, 3]);
  const keys = state.zoom ? [activeKey()] : state.open.slice(0, 4);
  const cells: ReadonlyArray<Rect> =
    keys.length <= 1
      ? [grid]
      : keys.length === 2
        ? cut(grid, "columns", [-1, -1], 1)
        : cut(grid, "rows", [-1, -1], 0).flatMap((half) => cut(half, "columns", [-1, -1], 1));
  keys.forEach((key, i) => {
    const cell = cells[i];
    if (!cell) return;
    const index = state.zoom ? state.active : i;
    const row = rowByKey(key);
    const focused = index === state.active;
    const inner = drawBox(frame.cells, cell, {
      border: focused ? "heavy" : "rounded",
      style: frame.styles.style(focused ? frame.theme.primary : frame.theme.muted),
      title: ` ${index + 1} ${badge(row)}${truncate(row?.title ?? "?", cell.columns - 10)} `,
    });
    const id = transcript(frame, inner, key, false);
    if (focused) cScroll = id;
  });
  text(frame, body.x, rule.y, "─".repeat(body.columns), frame.theme.muted);
  if (state.mode === "insert") composer(frame, input, activeKey(), "composer:tile", true);
  else
    text(
      frame,
      input.x,
      input.y,
      "-- NORMAL --  i compose · h/j/k/l or 1-4 move · o open · x close · z zoom · ctrl+d/u scroll · space palette",
      frame.theme.muted,
    );
  return state.mode === "insert" ? "-- INSERT --  esc back to normal · enter sends" : "";
}
let cScroll = "";

type PaletteItem = { value: string; label: string; run: () => void };
function paletteItems(rows: ReadonlyArray<ThreadRow>): PaletteItem[] {
  const actions: PaletteItem[] = [
    { value: "a:interrupt", label: "Interrupt the active thread", run: () => void interrupt(activeKey()) },
    { value: "a:close", label: "Close the active thread", run: closeActive },
    {
      value: "a:variant",
      label: "Next layout variant (F2)",
      run: () => cycleVariant(),
    },
  ];
  const threads = rows.map((row) => ({
    value: keyOf(row),
    label: `${badge(row)}${row.title} · ${row.project}`,
    run: () => openThread(keyOf(row)),
  }));
  const q = state.query.toLowerCase();
  return [...threads, ...actions].filter((item) => item.label.toLowerCase().includes(q));
}

function palette(frame: Frame, rows: ReadonlyArray<ThreadRow>) {
  const items = paletteItems(rows);
  state.paletteIndex = Math.min(state.paletteIndex, Math.max(0, items.length - 1));
  const box = center(frame.rect, Math.min(80, frame.rect.columns - 4), Math.min(20, frame.rect.rows - 4));
  Dialog.Root(
    frame,
    {
      id: "palette",
      open: state.palette,
      title: "Go to thread or run an action",
      onOpenChange: (open) => {
        state.palette = open;
        state.query = "";
        state.paletteIndex = 0;
      },
      // A dialog's keys run before the focused field, so the list moves while typing in the query.
      keys: (key) => {
        if (matchesShortcut(key, "down")) state.paletteIndex = Math.min(items.length - 1, state.paletteIndex + 1);
        else if (matchesShortcut(key, "up")) state.paletteIndex = Math.max(0, state.paletteIndex - 1);
        else if (matchesShortcut(key, "enter")) {
          const item = items[state.paletteIndex];
          if (item) pick(item);
        } else return false;
        return true;
      },
    },
    (root) =>
      Dialog.Content(root, box, (content) => {
        const [field, , list] = cut(content.rect, "rows", [1, 1, -1]);
        Input.Root(
          frame,
          {
            id: "palette-query",
            autoFocus: true,
            value: state.query,
            placeholder: "Type to filter · ↑↓ move · enter picks · esc closes",
            onValueChange: (value) => {
              state.query = value;
              state.paletteIndex = 0;
            },
          },
          (input) => Input.Field(input, field),
        );
        const highlighted = items[state.paletteIndex]?.value;
        Listbox.Root(
          frame,
          {
            id: "palette-items",
            focusable: false,
            items: items.map(({ value, label }) => ({ value, label: truncate(label, list.columns - 2) })),
            ...(highlighted ? { highlighted, value: highlighted } : {}),
            onValueChange: (value) => {
              const item = items.find((i) => i.value === value);
              if (item) pick(item);
            },
          },
          (listbox) => Listbox.Content(listbox, list),
        );
      }),
  );
}

function pick(item: PaletteItem) {
  item.run();
  state.palette = false;
  state.query = "";
  state.paletteIndex = 0;
  redrawApp();
}

function cycleVariant() {
  const order: Variant[] = ["A", "B", "C"];
  state.variant = order[(order.indexOf(state.variant) + 1) % order.length]!;
  state.mode = "normal";
  state.zoom = false;
}

function view(frame: Frame) {
  const status = atoms.get(environmentStatusAtom);
  const rows = atoms.get(threadRowsAtom);
  if (!status.ready || rows.length === 0) {
    text(frame, 1, 0, "Loading… (pair once with `node src/main.ts` first)", frame.theme.muted);
    atoms.endFrame();
    return;
  }
  if (state.open.length === 0) state.open = rows.slice(0, 3).map(keyOf);

  const [header, body, footer] = cut(frame.rect, "rows", [1, -1, 1]);
  text(frame, 1, header.y, truncate(status.text, header.columns - 2), frame.theme.muted);
  const hints =
    state.variant === "A"
      ? variantA(frame, body, rows)
      : state.variant === "B"
        ? variantB(frame, body, rows)
        : variantC(frame, body);
  const running = rowByKey(activeKey())?.running ? "● running · ctrl+x interrupts · " : "";
  text(frame, 1, footer.y, truncate(`${running}${hints}  ${state.notice}`, footer.columns - 34), frame.theme.muted);

  // The switcher: not part of any design.
  const pill = ` ◀ F2 ▶ ${state.variant}: ${VARIANTS[state.variant].name.split(" · ")[0]} · mouse ${mouse ? "on" : "off"} `;
  text(frame, frame.rect.columns - pill.length - 1, footer.y, pill, { inverse: true, bold: true });
  palette(frame, rows);
  atoms.endFrame();
}

function normalModeKeys(key: Key): boolean {
  const count = Math.min(4, state.open.length);
  const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : "";
  if (ch === "i" || key.name === "enter") state.mode = "insert";
  else if (ch === "l" || ch === "j") state.active = (state.active + (ch === "j" ? 2 : 1)) % count;
  else if (ch === "h" || ch === "k") state.active = (state.active - (ch === "k" ? 2 : 1) + count * 2) % count;
  else if (ch >= "1" && ch <= "4" && Number(ch) <= count) state.active = Number(ch) - 1;
  else if (ch === "z") state.zoom = !state.zoom;
  else if (ch === "x") closeActive();
  else if (ch === "o" || ch === " ") state.palette = true;
  else if (matchesShortcut(key, "ctrl+d")) scrollActive(cScroll, 10);
  else if (matchesShortcut(key, "ctrl+u")) scrollActive(cScroll, -10);
  else return false;
  return true;
}

// tui hands keys to the focused part first, and its text fields take ctrl+k (kill line) and
// ctrl+w (delete word). App-wide shortcuts must win, so they are pulled out of the raw input.
const GLOBAL_KEYS: Array<[RegExp, string]> = [
  [/\x0b|\x1b\[107;5u/g, "ctrl+k"],
  // tmux setups with vim-tmux-navigator take ctrl+h/j/k/l before the app sees them.
  [/\x10|\x1b\[112;5u/g, "ctrl+k"],
  [/\x17|\x1b\[119;5u/g, "ctrl+w"],
  [/\x18|\x1b\[120;5u/g, "ctrl+x"],
];
const listeners = new Set<(chunk: Uint8Array) => void>();
process.stdin.on("data", (chunk: Buffer) => {
  let data = chunk.toString("latin1");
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
  if (shortcut === "ctrl+k") {
    state.palette = !state.palette;
    state.query = "";
    state.paletteIndex = 0;
  } else if (shortcut === "ctrl+x") void interrupt(activeKey());
  else if (shortcut === "ctrl+w" && state.variant === "B" && !state.palette) closeActive();
  app.redraw();
}

const app = runApp({
  view,
  input: filteredInput,
  mouse: mouse ? { motion: false } : false,
  keys: (key) => {
    let handled = true;
    if (matchesShortcut(key, "f2")) cycleVariant();
    else if (state.palette) handled = false;
    else if (state.variant === "A" && matchesShortcut(key, "ctrl+b"))
      state.beside = state.beside ? null : (activeKey() ?? null);
    else if (state.variant === "A" && /^[123]$/.test(key.text) && key.alt)
      app.focus(["threads", "composer:left", "composer:right"][Number(key.text) - 1]!);
    else if (state.variant === "B" && key.alt && /^[1-9]$/.test(key.text) && Number(key.text) <= state.open.length)
      state.active = Number(key.text) - 1;
    else if (state.variant === "B" && matchesShortcut(key, "pageup")) scrollActive(bScroll, -10);
    else if (state.variant === "B" && matchesShortcut(key, "pagedown")) scrollActive(bScroll, 10);
    else if (state.variant === "C" && state.mode === "insert" && matchesShortcut(key, "escape"))
      state.mode = "normal";
    else if (state.variant === "C" && state.mode === "normal") handled = normalModeKeys(key);
    else handled = false;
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

// Screen dump for checking renders headlessly: each step sets state, then the next one reads the screen.
if (process.env.PROTOTYPE_DUMP) {
  const out: string[] = [];
  const steps: Array<[string, () => void]> = process.env.PROTOTYPE_KEYS
    ? [
        ["C l", () => ((state.variant = "C"), (state.open = rowsNow().slice(0, 4).map(keyOf)), app.press("l"))],
        ["C i x", () => (app.press("i"), app.type("x"))],
        ["C esc j", () => (app.press("escape"), app.press("j"))],
        ["B ctrl+k", () => ((state.variant = "B"), app.press("ctrl+k"))],
      ]
    : [
        ["A", () => (state.variant = "A")],
        ["A pinned beside", () => (state.beside = state.open[1] ?? null)],
        ["B", () => (state.variant = "B")],
        ["B palette", () => ((state.palette = true), (state.query = "replay"))],
        ["C normal", () => ((state.palette = false), (state.variant = "C"), (state.open = rowsNow().slice(0, 4).map(keyOf)))],
        ["C insert", () => (state.mode = "insert")],
      ];
  const next = (i: number) => {
    if (i > 0) out.push(`===== ${steps[i - 1]![0]}`, ...app.screen());
    if (i === steps.length) {
      NodeFS.writeFileSync(process.env.PROTOTYPE_DUMP!, out.join("\n"));
      app.exit(0);
      return;
    }
    steps[i]![1]();
    app.redraw();
    setTimeout(() => next(i + 1), 700);
  };
  setTimeout(() => next(0), 5000);
}
if (process.env.PROTOTYPE_SNAP) {
  setTimeout(() => {
    NodeFS.writeFileSync(process.env.PROTOTYPE_SNAP!, [`focused=${app.focused()} palette=${state.palette}`, ...app.screen()].join("\n"));
    app.exit(0);
  }, 9000);
}

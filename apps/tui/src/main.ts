import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { MessageId, type ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import {
  createMarkdown,
  drawLines,
  type Frame,
  Input,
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
  connectPairingUrl,
  environmentStatusAtom,
  feedKey,
  interruptTurn,
  startTurn,
  threadFeedAtom,
  threadRowsAtom,
  type ThreadRow,
} from "./state.ts";
import { stateDir } from "./storage.ts";

// Anything written to stdout would tear the screen, so logs (Effect's included) go to a file.
NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const log = NodeFS.createWriteStream(NodePath.join(stateDir, "tui.log"), { flags: "a" });
for (const level of ["log", "info", "warn", "error", "debug", "trace"] as const) {
  console[level] = (...args: unknown[]) => log.write(`[${level}] ${NodeUtil.format(...args)}\n`);
}

const registry = AtomRegistry.make();
let redrawApp = () => {};
const atoms = createAtomView(registry, () => redrawApp());

const state = {
  pairingUrl: "",
  selected: null as string | null,
  draft: "",
  notice: "",
  pairing: false,
};

async function pair(url: string) {
  state.pairing = true;
  state.notice = "Pairing…";
  redrawApp();
  const result = await runAtomCommand(registry, connectPairingUrl, url.trim());
  state.pairing = false;
  state.notice = result._tag === "Success" ? "Paired." : `Pairing failed: ${String(result.cause)}`;
  redrawApp();
}

// No model picker yet: `--model devReplay/showcase` overrides the thread's own model.
const modelArg = process.argv[process.argv.indexOf("--model") + 1];
const modelOverride: ModelSelection | undefined =
  process.argv.includes("--model") && modelArg?.includes("/")
    ? {
        instanceId: ProviderInstanceId.make(modelArg.slice(0, modelArg.indexOf("/"))),
        model: modelArg.slice(modelArg.indexOf("/") + 1),
      }
    : undefined;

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

async function interrupt(row: ThreadRow) {
  const result = await runAtomCommand(registry, interruptTurn, {
    environmentId: row.environmentId,
    input: { threadId: row.threadId },
  });
  state.notice =
    result._tag === "Success" ? "Interrupted." : `Interrupt failed: ${String(result.cause)}`;
  redrawApp();
}

/** `split` with one Rect per size, so destructuring is typed under noUncheckedIndexedAccess. */
function cut<const S extends ReadonlyArray<number>>(
  rect: Rect,
  direction: "rows" | "columns",
  sizes: S,
): { [K in keyof S]: Rect } {
  return split(rect, direction, [...sizes]) as unknown as { [K in keyof S]: Rect };
}

let markdown: ReturnType<typeof createMarkdown> | null = null;
// Laid-out lines per entry and width; only the streaming message changes between frames.
const layoutCache = new Map<string, { source: string; columns: number; lines: Line[] }>();

function entryLines(frame: Frame, entry: ThreadFeedEntry, columns: number): Line[] {
  markdown ??= createMarkdown(frame.styles, frame.theme);
  const muted = frame.styles.style(frame.theme.muted);
  const accent = frame.styles.style(frame.theme.primary);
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
              [
                { text: "❯ ", style: accent },
                { text: body.split("\n")[0] ?? "", style: bold },
              ],
              ...body
                .split("\n")
                .slice(1)
                .map((line) => [{ text: `  ${line}`, style: bold }]),
              [],
            ]
          : () => [...markdown!.lines(body + (streaming ? "▍" : ""), columns), []];
      break;
    }
    case "activity-group":
      source = entry.activities.map((a) => `${a.summary}\u0000${a.status}`).join("\u0001");
      layout = () => [
        ...entry.activities.map((activity): Line => [
          {
            text: activity.status === "failure" ? "✗ " : activity.live ? "◌ " : "· ",
            style:
              activity.status === "failure" ? frame.styles.style(frame.theme.destructive) : muted,
          },
          { text: truncate(activity.summary, columns - 2), style: muted },
        ]),
        [],
      ];
      break;
    default:
      source = entry.type;
      layout = () => [[{ text: `[${entry.type}]`, style: muted }], []];
  }
  const key = entry.id;
  const cached = layoutCache.get(key);
  if (cached && cached.source === source && cached.columns === columns) return cached.lines;
  const lines = layout();
  layoutCache.set(key, { source, columns, lines });
  return lines;
}

function pairingView(frame: Frame) {
  const muted = frame.theme.muted;
  const [, title, hint, field, , notice] = cut(frame.rect, "rows", [-1, 2, 2, 1, 1, -1]);
  text(frame, 2, title.y, "T3 Code terminal client (spike)", frame.theme.heading);
  text(
    frame,
    2,
    hint.y,
    "Paste a pairing URL from `t3 pair` (or Settings → Connections) and press Enter.",
    muted,
  );
  Input.Root(
    frame,
    {
      id: "pairing-url",
      label: "Pairing URL",
      agent: "secret",
      value: state.pairingUrl,
      placeholder: "https://host:port/pair#token=…",
      onValueChange: (value) => {
        state.pairingUrl = value;
      },
      onSubmit: (value) => {
        if (value.trim() && !state.pairing) void pair(value);
      },
    },
    (root) => Input.Field(root, { ...field, x: 2, columns: frame.rect.columns - 4 }),
  );
  text(frame, 2, notice.y, state.notice, muted);
}

function mainView(frame: Frame, rows: ReadonlyArray<ThreadRow>, status: string) {
  const muted = frame.theme.muted;
  const [header, body, footer] = cut(frame.rect, "rows", [1, -1, 1]);
  const [sidebar, , content] = cut(body, "columns", [
    Math.min(40, Math.floor(body.columns / 3)),
    1,
    -1,
  ]);

  text(frame, 1, header.y, truncate(status, header.columns - 2), muted);

  const selected =
    rows.find((row) => feedKey(row.environmentId, row.threadId) === state.selected) ?? rows[0];
  const feed = selected
    ? atoms.get(threadFeedAtom(feedKey(selected.environmentId, selected.threadId)))
    : null;

  // The composer is drawn first so it takes the focus at start.
  const columns = content.columns - 2;
  Textarea.Root(
    frame,
    {
      id: "composer",
      label: "Message",
      value: state.draft,
      placeholder: selected ? `Message ${selected.title}` : "No thread selected",
      onValueChange: (value) => {
        state.draft = value;
      },
      onSubmit: (value) => {
        const message = value.trim();
        if (!message || !selected) return;
        state.draft = "";
        void send(selected, message);
        frame.redraw();
      },
    },
    (root) => {
      const composerRows = Math.min(6, Math.max(1, root.api.rows(columns - 2)));
      const [transcript, rule, input] = cut(content, "rows", [-1, 1, composerRows]);
      text(frame, content.x, rule.y, "─".repeat(content.columns), muted);
      text(frame, content.x, input.y, "❯", frame.theme.primary);
      Textarea.Field(root, { ...input, x: content.x + 2, columns: columns - 2 });

      Listbox.Root(
        frame,
        {
          id: "threads",
          label: "Threads",
          activation: "automatic",
          items: rows.map((row) => ({
            value: feedKey(row.environmentId, row.threadId),
            label: truncate(`${row.title} · ${row.project}`, sidebar.columns - 2),
          })),
          ...(selected ? { value: feedKey(selected.environmentId, selected.threadId) } : {}),
          onValueChange: (value) => {
            state.selected = value;
          },
        },
        (list) => Listbox.Content(list, sidebar),
      );

      const lines: Line[] = [];
      if (feed) {
        for (const entry of feed.entries) lines.push(...entryLines(frame, entry, columns));
        if (feed.entries.length === 0)
          lines.push([{ text: `Thread ${feed.status}…`, style: frame.styles.style(muted) }]);
      }
      ScrollArea.Root(
        frame,
        {
          id: `feed:${state.selected ?? ""}`,
          label: "Transcript",
          total: lines.length,
          stickToEnd: true,
        },
        (area) =>
          ScrollArea.Viewport(
            area,
            { ...transcript, x: content.x, columns: columns + 1 },
            (viewport) => drawLines(frame, viewport.rect, lines, viewport.api.offset()),
          ),
      );
    },
  );

  const running = feed?.running ? "● running · ctrl+x interrupts · " : "";
  text(
    frame,
    1,
    footer.y,
    truncate(
      `${running}tab moves focus · enter sends · shift+enter new line · ctrl+c quits${state.notice ? `   ${state.notice}` : ""}`,
      footer.columns - 2,
    ),
    muted,
  );
}

function view(frame: Frame) {
  const status = atoms.get(environmentStatusAtom);
  const rows = atoms.get(threadRowsAtom);
  if (status.ready && status.count === 0) pairingView(frame);
  else if (!status.ready) text(frame, 1, 0, "Loading connections…", frame.theme.muted);
  else mainView(frame, rows, status.text || "Connecting…");
  atoms.endFrame();
}

const app = runApp({
  view,
  mouse: { motion: false },
  keys: (key) => {
    if (matchesShortcut(key, "ctrl+x")) {
      const rows = registry.get(threadRowsAtom);
      const row =
        rows.find((r) => feedKey(r.environmentId, r.threadId) === state.selected) ?? rows[0];
      if (row) void interrupt(row);
      return true;
    }
    return false;
  },
});
redrawApp = () => app.redraw();

const pairArg = process.argv.indexOf("--pair");
if (pairArg !== -1 && process.argv[pairArg + 1]) void pair(process.argv[pairArg + 1]!);

void app.done().then((code) => {
  atoms.dispose();
  registry.dispose();
  process.exit(code);
});

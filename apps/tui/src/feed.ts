import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { isInsideMarkdownCode } from "@t3tools/shared/composerContextReferences";
import { autolinkMarkdown, linkedLine, shortPaths } from "./links.ts";
import { elapsed, spinner } from "./look.ts";
import { createMarkdown, type Frame, type Line, surfaceOf, truncate, widthOf, wrap } from "tui";

/** Inline detail stops here; the rest waits for the pager. */
const INLINE_DETAIL_LINES = 20;

export interface FeedLayout {
  readonly lines: ReadonlyArray<Line>;
  /** The first line of each entry, by index. */
  readonly starts: ReadonlyArray<number>;
  /** The line after each entry's last, before any gap. */
  readonly ends: ReadonlyArray<number>;
  /** Blank rows held for images, which the transcript draws over them. */
  readonly bands: ReadonlyArray<FeedBand>;
}

/** An image the feed shows: one you attached, or a file the agent looked at. */
export type FeedPicture =
  | { readonly kind: "attachment"; readonly id: string }
  | { readonly kind: "path"; readonly path: string };

export interface FeedBand {
  readonly line: number;
  readonly rows: number;
  readonly pictures: ReadonlyArray<FeedPicture>;
}

/** Only PNGs: the terminal gets pixels, and a PNG is the one format decoded here. */
const isPng = (name: string) => /\.png$/i.test(name);
const MOST_PICTURES = 4;

const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g;
/** By message text: a reply's images are looked for once, not on every frame. */
const markdownPictures = new Map<string, ReadonlyArray<FeedPicture>>();

/** PNGs a reply shows with `![alt](path)`, outside code. */
function picturesInMarkdown(text: string): ReadonlyArray<FeedPicture> {
  const known = markdownPictures.get(text);
  if (known) return known;
  const found: FeedPicture[] = [];
  if (text.includes("![")) {
    for (const match of text.matchAll(MARKDOWN_IMAGE)) {
      const path = (match[1] ?? match[2])!;
      if (isPng(path) && !/^https?:/i.test(path) && !isInsideMarkdownCode(text, match.index + 1))
        found.push({ kind: "path", path });
    }
  }
  if (markdownPictures.size > 500) markdownPictures.clear();
  markdownPictures.set(text, found);
  return found;
}

function picturesOf(entry: ThreadFeedEntry): ReadonlyArray<FeedPicture> {
  if (entry.type === "message") {
    if (entry.message.role !== "user") {
      return entry.message.streaming
        ? []
        : picturesInMarkdown(entry.message.text).slice(0, MOST_PICTURES);
    }
    return entry.message.attachments
      .filter(
        (attachment) => attachment.type === "image" && /^image\/png$/i.test(attachment.mimeType),
      )
      .map((attachment) => ({ kind: "attachment" as const, id: attachment.id }))
      .slice(0, MOST_PICTURES);
  }
  if (entry.type === "viewed-images") {
    return entry.images
      .filter((image) => !image.pending && isPng(image.path))
      .map((image) => ({ kind: "path" as const, path: image.path }))
      .slice(0, MOST_PICTURES);
  }
  return [];
}

/** Steps sit under the prose that led to them; a gap opens only where the speaker changes. */
type Kind = "you" | "prose" | "step" | "card";

const kindOf = (entry: ThreadFeedEntry): Kind => {
  switch (entry.type) {
    case "message":
      return entry.message.role === "user" ? "you" : "prose";
    case "activity-group":
    case "work-toggle":
    case "run-fold":
    case "thinking":
      return "step";
    default:
      return "card";
  }
};

const gapBetween = (previous: Kind | null, next: Kind) =>
  previous === null || (next === "step" && (previous === "step" || previous === "prose")) ? 0 : 1;

/** A heading sits on what it heads: the blank Markdown leaves under one goes. */
function tightenHeadings(frame: Frame, lines: Line[]): Line[] {
  const plain = { bold: false, italic: false, strikethrough: false };
  const heading = frame.styles.style({ ...plain, ...frame.theme.heading });
  const top = frame.styles.style({ ...plain, ...frame.theme.heading, ...frame.theme.primary });
  return lines.filter(
    (line, index) =>
      !(
        line.length === 0 &&
        index > 0 &&
        lines[index - 1]!.every((span) => span.style === heading || span.style === top) &&
        (index === 1 || lines[index - 2]!.length === 0)
      ),
  );
}

/** Secondary rows hang this far in from the prose. */
const STEP_INDENT = "  ";

/** What `y` copies for an entry. */
export function entryCopyText(entry: ThreadFeedEntry): string {
  switch (entry.type) {
    case "message":
      return entry.message.text;
    case "activity-group":
      return entry.activities.map((activity) => activity.getCopyText()).join("\n\n");
    case "work-toggle":
      return entry.summary;
    case "run-fold":
      return entry.label;
    case "sent-message":
      return entry.text;
    case "viewed-images":
      return entry.images.map((image) => image.path).join("\n");
    default:
      return "";
  }
}

/** Entries the terminal can't draw, which `o` opens in T3 Code instead. */
export const entryOpensInApp = (entry: ThreadFeedEntry) =>
  entry.type === "html-render" || entry.type === "mcp-app" || entry.type === "viewed-images";

/** A message's fenced code blocks, for `c` to copy one. */
export function codeBlocks(entry: ThreadFeedEntry): Array<{ language: string; code: string }> {
  if (entry.type !== "message") return [];
  const blocks: Array<{ language: string; code: string }> = [];
  let open: { fence: string; language: string; lines: string[] } | null = null;
  for (const line of entry.message.text.split("\n")) {
    const fence = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
    if (open) {
      if (fence && fence[1]!.startsWith(open.fence) && !fence[2]) {
        blocks.push({ language: open.language, code: open.lines.join("\n") });
        open = null;
      } else open.lines.push(line);
    } else if (fence) open = { fence: fence[1]!, language: fence[2] ?? "", lines: [] };
  }
  return blocks;
}

/** Whether `o` has more of the entry to show than the transcript does. */
export const entryPages = (entry: ThreadFeedEntry) =>
  entry.type === "message" || entry.type === "activity-group";

/** An entry whole, for the pager: messages as Markdown, every step with all of its detail. */
/** One file's part of a unified diff, or null when the diff doesn't touch it. */
export function fileSection(diff: string, path: string): string | null {
  const sections = diff.split(/^(?=diff --git )/m);
  return (
    sections.find((section) => {
      const header = section.slice(0, section.indexOf("\n") >>> 0);
      return header.endsWith(` b/${path}`) || header.includes(` a/${path} `);
    }) ?? null
  );
}

/** A unified diff, coloured: additions, removals, hunk headers, and the rest dimmed. */
export function diffLines(frame: Frame, diff: string, columns: number): Line[] {
  const lines: Line[] = [];
  for (const raw of diff.split("\n")) {
    const tone =
      raw.startsWith("+++") || raw.startsWith("---")
        ? frame.theme.muted
        : raw.startsWith("+")
          ? frame.theme.success
          : raw.startsWith("-")
            ? frame.theme.destructive
            : raw.startsWith("@@")
              ? frame.theme.info
              : frame.theme.muted;
    if (raw === "") lines.push([]);
    for (const line of wrap(raw, columns)) lines.push(linkedLine(line, tone, frame.styles));
  }
  return lines;
}

export function entryPagerLines(frame: Frame, entry: ThreadFeedEntry, columns: number): Line[] {
  const style = frame.styles.style.bind(frame.styles);
  const muted = style(frame.theme.muted);
  if (entry.type === "message") {
    return createMarkdown(frame.styles, frame.theme).lines(
      autolinkMarkdown(entry.message.text),
      columns,
    );
  }
  if (entry.type !== "activity-group") {
    return wrap(entryCopyText(entry), columns).map((line) => [{ text: line, style: muted }]);
  }
  const lines: Line[] = [];
  for (const activity of entry.activities) {
    if (lines.length > 0) lines.push([]);
    const summary = style(
      activity.status === "failure" ? frame.theme.destructive : frame.theme.heading,
    );
    for (const line of wrap(activity.summary, columns))
      lines.push([{ text: line, style: summary }]);
    for (const raw of (activity.detail ?? "").split("\n")) {
      if (activity.detail == null) break;
      const tone = raw.startsWith("+")
        ? frame.theme.success
        : raw.startsWith("-")
          ? frame.theme.destructive
          : frame.theme.muted;
      for (const line of wrap(raw, columns)) lines.push(linkedLine(line, tone, frame.styles));
      if (raw === "") lines.push([]);
    }
  }
  return lines;
}

/** Whether Enter does something on the entry. */
export const entryToggles = (entry: ThreadFeedEntry) =>
  entry.type === "activity-group" || entry.type === "work-toggle";

/**
 * Lays the feed out as lines, caching each entry by its content, width and expansion, so a frame
 * while text streams in lays out only the entry that changed. A live step's spinner is the one
 * span patched per frame; the cached lines stay as they are.
 */
export function createFeedRenderer() {
  let markdown: ReturnType<typeof createMarkdown> | null = null;
  /** `spin` is the line whose glyph (its second span) turns while the entry is live, or -1. */
  const cache = new Map<string, { source: string; lines: Line[]; spin: number }>();

  function entryLines(
    frame: Frame,
    entry: ThreadFeedEntry,
    columns: number,
    expanded: boolean,
    now: number,
  ): { lines: Line[]; spin: number } {
    markdown ??= createMarkdown(frame.styles, frame.theme);
    const style = frame.styles.style.bind(frame.styles);
    const muted = style(frame.theme.muted);
    const plain = style({});
    /** One secondary row: indent, glyph, then text, each its own span. */
    const stepRow = (
      indent: string,
      glyph: string,
      glyphStyle: number,
      label: string,
      tail: ReadonlyArray<readonly [string, number]> = [],
    ): Line => {
      const room = Math.max(1, columns - indent.length - 2);
      const tailWidth = tail.reduce((sum, [text]) => sum + widthOf(text), 0);
      const fitted =
        tailWidth < room - 8
          ? truncate(label, room - tailWidth)
          : truncate(label + tail.map(([text]) => text).join(""), room);
      return [
        { text: indent, style: plain },
        { text: `${glyph} `, style: glyphStyle },
        { text: fitted, style: muted },
        ...(tailWidth < room - 8 ? tail.map(([text, s]) => ({ text, style: s })) : []),
      ];
    };
    let source: string;
    let layout: () => { lines: Line[]; spin: number };
    switch (entry.type) {
      case "message": {
        const { role, text, streaming, attachments } = entry.message;
        const attached = attachments.map((attachment) => attachment.name).join(" · ");
        source = `m\u0000${role}\u0000${text}\u0000${streaming}\u0000${frame.tint === null}\u0000${attached}`;
        layout =
          role === "user"
            ? () => {
                // A raised block, so your turns stand apart from the agent's text.
                const raised = surfaceOf(frame.theme, frame.tint);
                const bar = style({ ...raised, ...frame.theme.primary });
                const bodyInput = raised ?? { bold: true };
                const pad = style(raised ?? {});
                const width = Math.max(1, columns - 3);
                const lines = wrap(text, width).map((line): Line => [
                  { text: "▌ ", style: bar },
                  ...linkedLine(line, bodyInput, frame.styles),
                  { text: " ".repeat(Math.max(0, width - widthOf(line) + 1)), style: pad },
                ]);
                if (attached) {
                  const files = truncate(
                    `${attachments.length === 1 ? "attached" : `${attachments.length} attached`}: ${attached}`,
                    width,
                  );
                  lines.push([
                    { text: "▌ ", style: bar },
                    { text: files, style: style({ ...raised, ...frame.theme.muted }) },
                    { text: " ".repeat(Math.max(0, width - widthOf(files) + 1)), style: pad },
                  ]);
                }
                return { lines, spin: -1 };
              }
            : () => {
                const lines = markdown!.lines(
                  streaming ? `${autolinkMarkdown(text).trimEnd()}▍` : autolinkMarkdown(text),
                  columns,
                );
                while (lines.length > 0 && lines.at(-1)!.length === 0) lines.pop();
                return { lines: tightenHeadings(frame, lines), spin: -1 };
              };
        break;
      }
      case "activity-group": {
        source = `a\u0000${expanded}\u0000${entry.activities.map((a) => `${a.summary}\u0001${a.status}\u0001${a.live === true}\u0001${a.detail ?? ""}`).join("\u0002")}`;
        layout = () => {
          const failed = style(frame.theme.destructive);
          const activities = entry.activities;
          const glyph = (status: string | null) => (status === "failure" ? "✗" : "·");
          const glyphStyle = (status: string | null) => (status === "failure" ? failed : muted);
          const liveAt = activities.findLastIndex((activity) => activity.live === true);
          if (!expanded) {
            const last = activities.at(-1);
            const failures = activities.filter((activity) => activity.status === "failure").length;
            const many = activities.length > 1;
            const tail: Array<readonly [string, number]> = [];
            if (many) tail.push([` · ${activities.length} steps`, muted]);
            if (many && failures > 0) tail.push([` · ${failures} failed`, failed]);
            return {
              lines: [
                stepRow(
                  STEP_INDENT,
                  failures > 0 && !many ? "✗" : many ? "▸" : "·",
                  failures > 0 ? failed : muted,
                  shortPaths(last?.summary ?? ""),
                  tail,
                ),
              ],
              spin: liveAt >= 0 ? 0 : -1,
            };
          }
          const lines: Line[] = [];
          let spin = -1;
          const many = activities.length > 1;
          const indent = many ? `${STEP_INDENT}  ` : STEP_INDENT;
          if (many) lines.push(stepRow(STEP_INDENT, "▾", muted, `${activities.length} steps`));
          activities.forEach((activity, index) => {
            if (index === liveAt) spin = lines.length;
            lines.push(
              stepRow(
                indent,
                glyph(activity.status),
                glyphStyle(activity.status),
                shortPaths(activity.summary),
              ),
            );
            const detail = activity.detail ?? "";
            if (detail === "") return;
            const detailLines = detail.split("\n");
            for (const line of detailLines.slice(0, INLINE_DETAIL_LINES)) {
              const tone = line.startsWith("+")
                ? frame.theme.success
                : line.startsWith("-")
                  ? frame.theme.destructive
                  : frame.theme.muted;
              lines.push(linkedLine(`${indent}  ${line}`, tone, frame.styles, columns));
            }
            if (detailLines.length > INLINE_DETAIL_LINES) {
              lines.push([
                {
                  text: `${indent}  … ${detailLines.length - INLINE_DETAIL_LINES} more lines · o opens all`,
                  style: muted,
                },
              ]);
            }
          });
          return { lines, spin };
        };
        break;
      }
      case "work-toggle":
        source = `w\u0000${entry.summary}\u0000${entry.hiddenCount}\u0000${entry.live}`;
        layout = () => ({
          lines: [stepRow(STEP_INDENT, "▸", muted, shortPaths(entry.summary))],
          spin: entry.live ? 0 : -1,
        });
        break;
      case "run-fold":
        if (entry.workingSince) {
          return {
            lines: [
              stepRow(STEP_INDENT, "·", muted, `Working · ${elapsed(entry.workingSince, now)}`),
            ],
            spin: 0,
          };
        }
        source = `r\u0000${entry.label}\u0000${entry.expanded}`;
        layout = () => ({
          lines: [stepRow(STEP_INDENT, entry.expanded ? "▾" : "▸", muted, entry.label)],
          spin: -1,
        });
        break;
      case "thinking":
        return {
          lines: [
            stepRow(
              STEP_INDENT,
              "·",
              muted,
              `${entry.providerStartingLabel ?? entry.label ?? "Thinking"} · ${elapsed(entry.createdAt, now)}`,
            ),
          ],
          spin: 0,
        };
      case "sent-message": {
        const sent = entry.text;
        source = `s\u0000${sent}`;
        layout = () => {
          const lines = markdown!.lines(autolinkMarkdown(sent), columns);
          while (lines.length > 0 && lines.at(-1)!.length === 0) lines.pop();
          return {
            lines: [stepRow("", "↗", muted, "Sent to another thread"), ...lines],
            spin: -1,
          };
        };
        break;
      }
      case "viewed-images": {
        const names = entry.images.map((image) => shortPaths(image.path)).join(", ");
        source = `v\u0000${names}`;
        layout = () => ({
          lines: [stepRow(STEP_INDENT, "▣", muted, `Viewed ${names} · o opens in T3 Code`)],
          spin: -1,
        });
        break;
      }
      case "html-render":
      case "mcp-app": {
        const label =
          entry.type === "html-render"
            ? entry.render.title
            : `${entry.app.server} · ${entry.app.tool}`;
        source = `c\u0000${label}`;
        layout = () => ({
          lines: [stepRow(STEP_INDENT, "▣", muted, `${label} · o opens in T3 Code`)],
          spin: -1,
        });
        break;
      }
    }
    const key = `${entry.id}\u0000${columns}`;
    const cached = cache.get(key);
    if (cached && cached.source === source) return cached;
    const laid = { source, ...layout() };
    cache.set(key, laid);
    return laid;
  }

  return {
    layout(
      frame: Frame,
      entries: ReadonlyArray<ThreadFeedEntry>,
      columns: number,
      expanded: ReadonlySet<string>,
      now: number,
      /** The open run, for a last row that says it goes on or waits for you. */
      run: { readonly since: string; readonly waiting: boolean } | null = null,
      /** How tall images are drawn, or 0 for none. */
      pictureRows = 0,
    ): FeedLayout {
      const lines: Line[] = [];
      const starts: number[] = [];
      const ends: number[] = [];
      const bands: FeedBand[] = [];
      const turning = frame.styles.style(frame.theme.primary);
      const glyph = `${spinner(now)} `;
      let previous: Kind | null = null;
      let lastSpins = false;
      let spinning = -1;
      for (const entry of entries) {
        const kind = kindOf(entry);
        if (gapBetween(previous, kind) > 0) lines.push([]);
        previous = kind;
        starts.push(lines.length);
        const { lines: laid, spin } = entryLines(
          frame,
          entry,
          columns,
          expanded.has(entry.id),
          now,
        );
        lastSpins = spin >= 0;
        if (spin >= 0) spinning = lines.length + spin;
        lines.push(...laid);
        const pictures = pictureRows > 0 ? picturesOf(entry) : [];
        if (pictures.length > 0) {
          bands.push({ line: lines.length, rows: pictureRows, pictures });
          for (let row = 0; row < pictureRows; row++) lines.push([]);
        }
        ends.push(lines.length);
      }
      // One spinner: the lowest live row, nearest where the work happens.
      if (spinning >= 0) {
        const line = lines[spinning]!;
        lines[spinning] = [line[0]!, { text: glyph, style: turning }, ...line.slice(2)];
      }
      // The feed's own thinking or live fold row already says it works.
      const saysWorking = entries.some(
        (entry) => entry.type === "thinking" || (entry.type === "run-fold" && entry.workingSince),
      );
      if (run !== null && (run.waiting || !saysWorking)) {
        if (gapBetween(previous, "step") > 0) lines.push([]);
        const muted = frame.styles.style(frame.theme.muted);
        // Waiting on an answer is not work: no spinner, and nothing to redraw for.
        lines.push(
          run.waiting
            ? [
                { text: STEP_INDENT, style: muted },
                { text: "? ", style: frame.styles.style(frame.theme.warning) },
                { text: "Waiting for your answer", style: muted },
              ]
            : [
                { text: STEP_INDENT, style: muted },
                // One spinner is enough: a live step right above already turns.
                lastSpins ? { text: "· ", style: muted } : { text: glyph, style: turning },
                { text: `Working · ${elapsed(run.since, now)}`, style: muted },
              ],
        );
      }
      // Room between the last line and the composer.
      lines.push([]);
      return { lines, starts, ends, bands };
    },
  };
}

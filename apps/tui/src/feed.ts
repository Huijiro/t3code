import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { autolinkMarkdown, linkedLine } from "./links.ts";
import { createMarkdown, type Frame, type Line, surfaceOf, truncate, widthOf, wrap } from "tui";

/** Inline detail stops here; the rest waits for the pager. */
const INLINE_DETAIL_LINES = 20;

export interface FeedLayout {
  readonly lines: ReadonlyArray<Line>;
  /** The first line of each entry, by index. */
  readonly starts: ReadonlyArray<number>;
}

const elapsed = (since: string, now: number) => {
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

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
    default:
      return "";
  }
}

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
 * while text streams in lays out only the entry that changed.
 */
export function createFeedRenderer() {
  let markdown: ReturnType<typeof createMarkdown> | null = null;
  const cache = new Map<string, { source: string; lines: Line[] }>();

  function entryLines(
    frame: Frame,
    entry: ThreadFeedEntry,
    columns: number,
    expanded: boolean,
    now: number,
  ): Line[] {
    markdown ??= createMarkdown(frame.styles, frame.theme);
    const style = frame.styles.style.bind(frame.styles);
    const muted = style(frame.theme.muted);
    let source: string;
    let layout: () => Line[];
    switch (entry.type) {
      case "message": {
        const { role, text, streaming } = entry.message;
        source = `m\u0000${role}\u0000${text}\u0000${streaming}\u0000${frame.tint === null}`;
        layout =
          role === "user"
            ? () => {
                // A raised block, so your turns stand apart from the agent's text.
                const raised = surfaceOf(frame.theme, frame.tint);
                const bar = style({ ...raised, ...frame.theme.primary });
                const bodyInput = raised ?? { bold: true };
                const pad = style(raised ?? {});
                const width = Math.max(1, columns - 3);
                const blank = (): Line => [
                  { text: "▌", style: bar },
                  { text: " ".repeat(columns - 1), style: pad },
                ];
                return [
                  ...(raised ? [blank()] : []),
                  ...wrap(text, width).map((line): Line => [
                    { text: "▌ ", style: bar },
                    ...linkedLine(line, bodyInput, frame.styles),
                    { text: " ".repeat(Math.max(0, width - widthOf(line) + 1)), style: pad },
                  ]),
                  ...(raised ? [blank()] : []),
                  [],
                ];
              }
            : () => [
                ...markdown!.lines(autolinkMarkdown(text) + (streaming ? "▍" : ""), columns),
                [],
              ];
        break;
      }
      case "activity-group": {
        source = `a\u0000${expanded}\u0000${entry.activities.map((a) => `${a.summary}\u0001${a.status}\u0001${a.detail ?? ""}`).join("\u0002")}`;
        layout = () => {
          const failed = style(frame.theme.destructive);
          const glyph = (live: boolean | undefined, status: string | null) =>
            status === "failure" ? "✗" : live ? "◌" : "•";
          const activities = entry.activities;
          if (!expanded) {
            const last = activities.at(-1);
            const count = activities.length > 1 ? `${activities.length} steps · ` : "";
            const anyFailed = activities.some((activity) => activity.status === "failure");
            return [
              [
                {
                  text: truncate(
                    `${activities.length > 1 ? "▸" : glyph(last?.live ?? false, last?.status ?? "")} ${count}${last?.summary ?? ""}`,
                    columns,
                  ),
                  style: anyFailed ? failed : muted,
                },
              ],
              [],
            ];
          }
          const lines: Line[] = [];
          if (activities.length > 1)
            lines.push([{ text: `▾ ${activities.length} steps`, style: muted }]);
          for (const activity of activities) {
            lines.push([
              {
                text: truncate(
                  `${glyph(activity.live, activity.status)} ${activity.summary}`,
                  columns,
                ),
                style: activity.status === "failure" ? failed : muted,
              },
            ]);
            const detail = activity.detail ?? "";
            if (detail === "") continue;
            const detailLines = detail.split("\n");
            for (const line of detailLines.slice(0, INLINE_DETAIL_LINES)) {
              const tone = line.startsWith("+")
                ? frame.theme.success
                : line.startsWith("-")
                  ? frame.theme.destructive
                  : frame.theme.muted;
              lines.push(linkedLine(truncate(`  ${line}`, columns), tone, frame.styles));
            }
            if (detailLines.length > INLINE_DETAIL_LINES) {
              lines.push([
                {
                  text: `  … ${detailLines.length - INLINE_DETAIL_LINES} more lines · o opens all`,
                  style: muted,
                },
              ]);
            }
          }
          lines.push([]);
          return lines;
        };
        break;
      }
      case "work-toggle":
        source = `w\u0000${entry.summary}\u0000${entry.hiddenCount}`;
        layout = () => [[{ text: truncate(`▸ ${entry.summary}`, columns), style: muted }], []];
        break;
      case "run-fold":
        source = `r\u0000${entry.label}\u0000${entry.workingSince ?? ""}`;
        layout = () => [
          [
            {
              text: truncate(
                entry.workingSince
                  ? `◌ Working · ${elapsed(entry.workingSince, now)}`
                  : `▸ ${entry.label}`,
                columns,
              ),
              style: muted,
            },
          ],
          [],
        ];
        if (entry.workingSince) return layout();
        break;
      case "thinking":
        return [
          [
            {
              text: `◌ ${entry.providerStartingLabel ?? entry.label ?? "Thinking"} · ${elapsed(entry.createdAt, now)}`,
              style: style(frame.theme.primary),
            },
          ],
          [],
        ];
      default:
        source = entry.type;
        layout = () => [
          [{ text: `▣ ${entry.type.replace("-", " ")} (open it in the app)`, style: muted }],
          [],
        ];
    }
    const key = `${entry.id}\u0000${columns}`;
    const cached = cache.get(key);
    if (cached && cached.source === source) return cached.lines;
    const lines = layout();
    cache.set(key, { source, lines });
    return lines;
  }

  return {
    layout(
      frame: Frame,
      entries: ReadonlyArray<ThreadFeedEntry>,
      columns: number,
      expanded: ReadonlySet<string>,
      now: number,
    ): FeedLayout {
      const lines: Line[] = [];
      const starts: number[] = [];
      for (const entry of entries) {
        starts.push(lines.length);
        for (const line of entryLines(frame, entry, columns, expanded.has(entry.id), now)) {
          lines.push(line);
        }
      }
      return { lines, starts };
    },
  };
}

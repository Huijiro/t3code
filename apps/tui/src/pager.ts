import { part, plural, t } from "gt-i18n";
import {
  drawLines,
  type Frame,
  type Key,
  type Line,
  matchesShortcut,
  type Rect,
  text,
  truncate,
  widthOf,
} from "tui";

import { drawHints, drawSpread } from "./look.ts";

/** One transcript entry full screen, for what the transcript cuts short: long diffs, plans, output. */
export interface Pager {
  readonly title: string;
  readonly render: (frame: Frame, columns: number) => Line[];
  /** What `y` copies. */
  readonly copyText: string;
  laidOut: { readonly columns: number; readonly lines: Line[] } | null;
  top: number;
  rows: number;
  query: string;
  /** Typing a search after `/`. */
  searching: boolean;
  /** The line of the current match, or -1. */
  hit: number;
}

export function openPager(
  title: string,
  copyText: string,
  render: (frame: Frame, columns: number) => Line[],
): Pager {
  return {
    title,
    render,
    copyText,
    laidOut: null,
    top: 0,
    rows: 1,
    query: "",
    searching: false,
    hit: -1,
  };
}

const lineText = (line: Line) => line.map((span) => span.text).join("");

function linesOf(pager: Pager, frame: Frame, columns: number) {
  if (pager.laidOut?.columns !== columns) {
    pager.laidOut = { columns, lines: pager.render(frame, columns) };
  }
  return pager.laidOut.lines;
}

function matchingLines(pager: Pager): number[] {
  const query = pager.query.toLowerCase();
  if (query === "" || !pager.laidOut) return [];
  const found: number[] = [];
  pager.laidOut.lines.forEach((line, index) => {
    if (lineText(line).toLowerCase().includes(query)) found.push(index);
  });
  return found;
}

/** Moves to the next match from the current one, wrapping; `back` searches upward. */
function jump(pager: Pager, back: boolean) {
  const found = matchingLines(pager);
  if (found.length === 0) {
    pager.hit = -1;
    return;
  }
  const from = pager.hit === -1 ? pager.top - (back ? 0 : 1) : pager.hit;
  const next = back
    ? ([...found].reverse().find((line) => line < from) ?? found.at(-1)!)
    : (found.find((line) => line > from) ?? found[0]!);
  pager.hit = next;
  if (next < pager.top || next >= pager.top + pager.rows) {
    pager.top = Math.max(0, next - Math.floor(pager.rows / 3));
  }
}

export function pagerKeys(
  pager: Pager,
  key: Key,
  actions: { readonly close: () => void; readonly copy: (text: string) => void },
): boolean {
  if (pager.searching) {
    if (matchesShortcut(key, "escape")) {
      pager.searching = false;
      pager.query = "";
      pager.hit = -1;
    } else if (matchesShortcut(key, "enter")) {
      pager.searching = false;
      pager.hit = -1;
      jump(pager, false);
    } else if (matchesShortcut(key, "backspace")) pager.query = pager.query.slice(0, -1);
    else if (key.name === "char" && !key.ctrl && !key.alt) pager.query += key.text;
    else if (key.name === "paste") pager.query += key.text.replace(/\s+/g, " ");
    else return false;
    return true;
  }
  const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : "";
  const scroll = (by: number) => {
    pager.top += by;
  };
  if (ch === "q" || matchesShortcut(key, "escape")) actions.close();
  else if (ch === "j" || matchesShortcut(key, "down")) scroll(1);
  else if (ch === "k" || matchesShortcut(key, "up")) scroll(-1);
  else if (ch === "d" || matchesShortcut(key, "ctrl+d")) scroll(Math.floor(pager.rows / 2));
  else if (ch === "u" || matchesShortcut(key, "ctrl+u")) scroll(-Math.floor(pager.rows / 2));
  else if (ch === " " || ch === "f" || matchesShortcut(key, "pagedown")) scroll(pager.rows - 1);
  else if (ch === "b" || matchesShortcut(key, "pageup")) scroll(-(pager.rows - 1));
  else if (ch === "g" || matchesShortcut(key, "home")) pager.top = 0;
  else if (ch === "G" || matchesShortcut(key, "end")) pager.top = Number.MAX_SAFE_INTEGER;
  else if (ch === "/") {
    pager.searching = true;
    pager.query = "";
  } else if (ch === "n") jump(pager, false);
  else if (ch === "N") jump(pager, true);
  else if (ch === "y") actions.copy(pager.copyText);
  else return false;
  return true;
}

export function drawPager(frame: Frame, rect: Rect, pager: Pager) {
  const muted = frame.theme.muted;
  const body = {
    x: rect.x + 2,
    y: rect.y + 2,
    columns: Math.max(1, rect.columns - 4),
    rows: Math.max(1, rect.rows - 4),
  };
  const lines = linesOf(pager, frame, body.columns);
  pager.rows = body.rows;
  pager.top = Math.max(0, Math.min(pager.top, lines.length - body.rows));

  const end = Math.min(lines.length, pager.top + body.rows);
  const where =
    lines.length <= body.rows
      ? t`${plural({ count: lines.length }, { one: part`${{ count: lines.length }} line`, other: part`${{ count: lines.length }} lines` })}`
      : t`${{ first: String(pager.top + 1) }}–${{ last: String(end) }} of ${{ total: String(lines.length) }}`;
  drawSpread(
    frame,
    { ...rect, x: rect.x + 1, columns: rect.columns - 2 },
    rect.y,
    pager.title,
    frame.theme.heading,
    where,
    muted,
  );
  text(frame, rect.x + 1, rect.y + 1, "─".repeat(Math.max(0, rect.columns - 2)), muted);

  drawLines(frame, body, lines, pager.top);
  if (pager.query !== "") {
    const query = pager.query.toLowerCase();
    for (let index = pager.top; index < end; index++) {
      const line = lineText(lines[index]!);
      const lower = line.toLowerCase();
      for (let at = lower.indexOf(query); at !== -1; at = lower.indexOf(query, at + query.length)) {
        const column = widthOf(line.slice(0, at));
        if (column >= body.columns) break;
        text(
          frame,
          body.x + column,
          body.y + index - pager.top,
          truncate(line.slice(at, at + query.length), body.columns - column),
          index === pager.hit ? { ...frame.theme.match, inverse: true } : frame.theme.match,
        );
      }
    }
  }

  const footer = rect.y + rect.rows - 1;
  if (pager.searching) {
    const found = matchingLines(pager).length;
    drawSpread(
      frame,
      { ...rect, x: rect.x + 1, columns: rect.columns - 2 },
      footer,
      `/${pager.query}▏`,
      frame.theme.primary,
      pager.query === ""
        ? `enter ${t({ context: "key hint, verb" })`search`} · esc ${t({ context: "key hint, verb" })`cancel`}`
        : `${t`${plural({ count: found }, { one: part`${{ count: found }} line`, other: part`${{ count: found }} lines` })}`} · enter`,
      muted,
    );
    return;
  }
  const hints: Array<readonly [string, string]> = [
    ["j/k", t({ context: "key hint, verb" })`scroll`],
    ["ctrl+d/u", t({ context: "key hint: scrolls half a page" })`half page`],
    ["space/b", t({ context: "key hint: scrolls a page" })`page`],
    ["g/G", t({ context: "key hint: jumps to the top or the end" })`top/end`],
    ["/", t({ context: "key hint, verb" })`search`],
  ];
  if (pager.query !== "") {
    hints.push(["n/N", t({ context: "key hint: next or previous match" })`next/prev`]);
  }
  hints.push(
    ["y", t({ context: "key hint, verb" })`copy`],
    ["q", t({ context: "key hint, verb: closes the pager" })`close`],
  );
  drawHints(frame, rect.x + 1, footer, rect.columns - 2, hints);
}

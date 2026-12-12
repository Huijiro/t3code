import {
  drawBox,
  type Frame,
  paint,
  type Rect,
  type StyleInput,
  surfaceOf,
  text,
  truncate,
  widthOf,
} from "tui";

/** A raised background, a tint of the terminal's own; null until the terminal says what it is. */
export const surface = (frame: Frame) => surfaceOf(frame.theme, frame.tint);

export type Hint = readonly [key: string, label: string];

/** Key hints in a row: the key bright, what it does muted. Pairs that don't fit are left out. */
export function drawHints(
  frame: Frame,
  x: number,
  y: number,
  columns: number,
  hints: ReadonlyArray<Hint>,
  /** What the row is drawn on, such as a dialog's surface. */
  on: StyleInput = {},
) {
  // The gaps too: over a dialog, what's underneath would show through them.
  paint(frame, { x, y, columns, rows: 1 }, on);
  let at = x;
  for (const [key, label] of hints) {
    const width = widthOf(key) + 1 + widthOf(label);
    if (at + width > x + columns) break;
    text(frame, at, y, key, { ...on, ...frame.theme.heading });
    text(frame, at + widthOf(key) + 1, y, label, { ...on, ...frame.theme.muted });
    at += width + 3;
  }
}

/** A rounded border with a title in its top edge; returns the rect inside it. */
export function drawPanel(
  frame: Frame,
  rect: Rect,
  options: {
    readonly style: StyleInput;
    readonly title?: string;
    readonly titleStyle?: StyleInput;
  },
): Rect {
  return drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style(options.style),
    ...(options.title
      ? {
          title: options.title,
          titleStyle: frame.styles.style(options.titleStyle ?? options.style),
        }
      : {}),
  });
}

/** `left` at the start of the row and `right` at its end, `right` winning when they collide. */
export function drawSpread(
  frame: Frame,
  rect: Rect,
  y: number,
  left: string,
  leftStyle: StyleInput,
  right: string,
  rightStyle: StyleInput,
) {
  const rightWidth = Math.min(widthOf(right), rect.columns);
  const room = Math.max(0, rect.columns - rightWidth - (right ? 2 : 0));
  if (room > 0) text(frame, rect.x, y, truncate(left, room), leftStyle);
  if (right) text(frame, rect.x + rect.columns - rightWidth, y, right, rightStyle, rect);
}

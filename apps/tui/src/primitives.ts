import { definePrimitive, type Frame, type Key, type Rect, type RootProps } from "tui";

interface ShellProps extends RootProps {
  readonly keysFirst: (key: Key) => boolean;
}

/**
 * Wraps the whole view in one open trap, so its `keysFirst` hears every key before the focused
 * text field does. tui routes keys to a focused field first, which would swallow app shortcuts.
 */
const ShellParts = definePrimitive({
  name: "t3-shell",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => ({
    Root,
    Content: slot("content", {
      trap: true,
      keysFirst: (key, part) => (part.props as ShellProps).keysFirst(key),
    }),
  }),
});

export function shell(frame: Frame, props: ShellProps, draw: () => void) {
  ShellParts.Root(frame, props, (root) => ShellParts.Content(root, frame.rect, () => draw()));
}

interface PaneProps extends RootProps {
  readonly keys?: (key: Key) => boolean;
  readonly wheel?: (key: Key) => boolean;
  /** Clicks and other mouse reports, with the cell they happened at. */
  readonly mouse?: (key: Key) => boolean;
}

/** A focusable region the app draws itself: the sidebar, the transcript, the request card. */
const PaneParts = definePrimitive({
  name: "t3-pane",
  state: () => ({}),
  api: () => ({}),
  slots: (slot, Root) => ({
    Root,
    Body: slot("body", {
      focusable: true,
      keys: (key, part) => (part.props as PaneProps).keys?.(key) === true,
      wheel: (key, part) => (part.props as PaneProps).wheel?.(key) === true,
      mouse: (key, part) => (part.props as PaneProps).mouse?.(key) === true,
    }),
  }),
});

export function pane(frame: Frame, rect: Rect, props: PaneProps, draw: (focused: boolean) => void) {
  PaneParts.Root(frame, props, (root) => PaneParts.Body(root, rect, (part) => draw(part.focused)));
}

import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

export type Marker = "needs" | "working" | "failed" | "done" | "woke" | "limited" | "offline";

const MARKERS: Record<"nerd" | "plain", Record<Marker, string>> = {
  nerd: {
    needs: "",
    working: "",
    failed: "",
    done: "",
    woke: "\u{f04b2}",
    limited: "",
    offline: "\u{f05aa}",
  },
  plain: {
    needs: "?",
    working: "●",
    failed: "✗",
    done: "✓",
    woke: "↻",
    limited: "‖",
    offline: "○",
  },
};

export function markerGlyph(set: "nerd" | "plain", marker: Marker | null): string {
  return marker === null ? " " : MARKERS[set][marker];
}

/** The row's one marker: what it needs from you first, then what it is doing. */
export function markerFor(input: {
  readonly status: ThreadListStatus;
  readonly unseenCompletion: boolean;
  readonly woke: boolean;
}): Marker | null {
  switch (input.status) {
    case "approval":
    case "input":
    case "request":
      return "needs";
    case "failed":
      return "failed";
    case "limited":
      return "limited";
    case "offline":
    case "reconnecting":
    case "connecting":
      return "offline";
    case "preparing":
    case "working":
    case "waiting":
      return "working";
    case "ready":
      return input.woke ? "woke" : input.unseenCompletion ? "done" : null;
  }
}

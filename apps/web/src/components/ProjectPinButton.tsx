import { useAtomValue } from "@effect/atom-react";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PinIcon, PinOffIcon } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
} from "react";

import { resolveShortcutCommand } from "../keybindings";
import { registerCommands } from "../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../state/server";

import { cn } from "~/lib/utils";
import { Button } from "./ui/button";

/** The thread pin shortcut, for lists that pin their highlighted row from their own keydown. */
export function isProjectPinShortcut(
  event: ReactKeyboardEvent,
  keybindings: ResolvedKeybindingsConfig,
): boolean {
  return (
    resolveShortcutCommand(event.nativeEvent, keybindings, {
      platform: navigator.platform,
      context: { modelPickerOpen: false, editableFocus: true },
    }) === "thread.pin"
  );
}

/**
 * The thread pin shortcut pins the highlighted row of a project search while that search has
 * focus. `pinHighlighted` returns false when no pinnable project is highlighted.
 */
export function useProjectSearchPinShortcut(
  searchRef: RefObject<HTMLElement | null>,
  pinHighlighted: (event: KeyboardEvent) => boolean | void,
) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const pin = useEffectEvent(pinHighlighted);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the pin command scope for this project search
  useEffect(
    () =>
      registerCommands(
        { "thread.pin": (event) => pin(event) },
        {
          capture: true,
          when: (event) =>
            event.target instanceof Node && searchRef.current?.contains(event.target) === true,
          keybindings: () => keybindings,
          context: () => ({ modelPickerOpen: false, editableFocus: true }),
        },
      ),
    [keybindings, searchRef],
  );
}

/**
 * Pin toggle for a project row in a menu or list. A pinned project always shows its pin;
 * an unpinned one shows it only on the highlighted row. Keyboard users get a shortcut
 * from the list that hosts it, so the button stays out of the tab order.
 */
export function ProjectPinButton(props: {
  readonly name: string;
  readonly pinned: boolean;
  readonly onToggle: () => void;
  readonly shortcutLabel?: string | null;
  /** For lists that track their own active row instead of the primitive's highlight. */
  readonly active?: boolean;
}) {
  const gt = useGT();
  const action = props.pinned ? gt`Unpin ${{ name: props.name }}` : gt`Pin ${{ name: props.name }}`;
  return (
    <span
      className={cn(
        "group/pin ml-auto flex",
        !(props.pinned || props.active) && "opacity-0 pointer-coarse:opacity-100",
        !props.pinned && props.active === undefined && "in-data-highlighted:opacity-100",
        // Hovering the row the primitive already highlights doesn't move the list's active row.
        props.active === false && "in-[[data-highlighted]:hover]:opacity-100",
      )}
    >
      <Button
        size="icon-xs"
        variant="ghost-muted"
        tabIndex={-1}
        aria-hidden="true"
        title={
          props.shortcutLabel ? gt`${{ action }} (${{ shortcut: props.shortcutLabel }})` : action
        }
        onPointerDown={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.preventDefault()}
        // Base UI select items commit on mouseup once the popup has been open briefly.
        onMouseUp={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          props.onToggle();
        }}
      >
        {props.pinned ? (
          <>
            <PinIcon className="size-3.5 group-hover/pin:hidden" />
            <PinOffIcon className="hidden size-3.5 group-hover/pin:block" />
          </>
        ) : (
          <PinIcon className="size-3.5" />
        )}
      </Button>
    </span>
  );
}

import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { useEffect, useEffectEvent } from "react";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { chatKeybindings, type ShortcutMatchContext } from "../../keybindings";
import { isElementOfAnyWindow } from "../../lib/ownerWindow";
import { isTerminalCloseConfirmPending } from "../../lib/terminalCloseConfirm";
import {
  preventRepeatedTerminalCloseShortcut,
  preventTerminalCloseShortcut,
} from "../../lib/terminalCloseShortcut";
import { getTerminalFocusOwner, type TerminalFocusOwner } from "../../lib/terminalFocus";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { type CommandHandler, registerCommands } from "../../shortcuts/dispatcher";
import { isRightPanelShortcutBlockedByContextMenu } from "../../shortcuts/rightPanelShortcuts";
import type { BranchToolbarHandle } from "../BranchToolbar";
import { isInsideComposerFloatingLayer } from "./composerEventScope";
import {
  shouldTypeToFocusComposer,
  TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR,
} from "./composerFocusRedirect";
import { composerShortcutCommands } from "./composerShortcuts";

/** Returning false lets the key through, except for cycling while a terminal owns focus. */
export type ChatShortcutHandler = (context: {
  readonly event: KeyboardEvent;
  readonly terminalFocusOwner: TerminalFocusOwner | null;
}) => boolean | void;

export type ChatShortcutCommands = Partial<Record<KeybindingCommand, ChatShortcutHandler>>;

/** Window-level commands the main chat still runs while focus is in its side chat pane. */
const SIDE_CHAT_PANE_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "rightPanel.toggle",
  "rightPanel.close",
  "rightPanel.toggleMaximized",
]);
/** A side chat's own commands, run from anywhere in its pane: its find, copy, and queue. */
const SIDE_CHAT_OWN_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "chat.find",
  "thread.copyReference",
  "thread.steerQueuedMessage",
  "thread.editQueuedMessage",
]);
// The narrow right panel renders as a sheet-popup, so it must not block closing itself.
const OPEN_LAYER = `:is(${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR}):not([data-slot="sheet-popup"])`;

// The mobile sidebar is a layer of the app, not a popup a chat opened.
const PORTALLED_POPUP = `${OPEN_LAYER}:not([data-slot="sidebar"])`;

// Popups portal out of the side chat pane, so DOM ancestry cannot name their chat;
// the embedded pane that last took focus or a pointer press owns them instead.
const popupOwners = new WeakMap<Document, Element>();
const embeddedPanes = new Set<Element>();

function isInsidePortalledPopup(target: Element): boolean {
  return isInsideComposerFloatingLayer(target) || target.closest(PORTALLED_POPUP) !== null;
}

function trackPopupOwner(target: EventTarget | null) {
  if (!isElementOfAnyWindow(target) || target.hasAttribute("data-base-ui-focus-guard")) return;
  const pane = target.closest("[data-side-chat-pane]");
  if (pane === null && isInsidePortalledPopup(target)) return;
  if (pane && embeddedPanes.has(pane)) popupOwners.set(target.ownerDocument, pane);
  else popupOwners.delete(target.ownerDocument);
}

const onPopupOwnerEvent = (event: Event) => trackPopupOwner(event.target);

/** A thread pop-out's pane is alone in its window, so a key on the bare page is its key too. */
function isOwnBarePage(pane: HTMLElement | null, target: EventTarget | null): boolean {
  return pane !== null && pane.ownerDocument !== document && target === pane.ownerDocument.body;
}

/** Whether a key event belongs to a side chat: pressed in its pane or in a popup it opened. */
export function isSideChatShortcutTarget(target: EventTarget | null): boolean {
  return sideChatOwnerFor(target) !== null;
}

/**
 * Whether a side chat's key was pressed in its pane or a composer popup. Its other popups,
 * such as a message menu, keep their keys: neither chat acts on them.
 */
export function isSideChatCommandTarget(target: EventTarget | null): boolean {
  return (
    isElementOfAnyWindow(target) &&
    (target.closest("[data-side-chat-pane]") !== null || isInsideComposerFloatingLayer(target))
  );
}

function sideChatOwnerFor(target: EventTarget | null): Element | null {
  if (!isElementOfAnyWindow(target)) return null;
  const pane = target.closest("[data-side-chat-pane]");
  if (pane) return pane;
  const popupOwner = popupOwners.get(target.ownerDocument);
  return popupOwner?.isConnected &&
    isInsidePortalledPopup(target) &&
    popupOwner.closest("[inert]") === null
    ? popupOwner
    : null;
}

interface ChatShortcutsInput {
  readonly enabled: boolean;
  /**
   * A side chat inside another chat handles its pane's find and queue, composer chords, and
   * the popups it portals out via a capture listener on `window`, while keeping Escape find
   * dismissal on its pane and leaving non-composer window shortcuts to the outer chat.
   */
  readonly embedded?: boolean;
  readonly composerElement?: HTMLElement | null;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly scriptKeybindings: ResolvedKeybindingsConfig;
  readonly getShortcutContext: (target: EventTarget | null) => ShortcutMatchContext & {
    readonly modelPickerOpen: boolean;
  };
  readonly threadFindActive: boolean;
  /** Takes type-to-focus keys and the composer and branch toolbar chords. */
  readonly composerRef: ComposerHandleRef;
  readonly branchToolbarRef: { readonly current: BranchToolbarHandle | null };
  readonly closeThreadFind: () => void;
  readonly commands: ChatShortcutCommands;
  /** Handles commands not in `commands`, such as project scripts. */
  readonly fallback: (command: KeybindingCommand) => ChatShortcutHandler | undefined;
}

const shortcutContextByEvent = new WeakMap<
  KeyboardEvent,
  ReturnType<ChatShortcutsInput["getShortcutContext"]>
>();

/**
 * The chat's keyboard commands, plus Escape closing thread find.
 * Scopes register once; the effect events read the latest input, so handlers
 * act on the current render without re-registering on every change.
 */
export function useChatShortcuts(input: ChatShortcutsInput) {
  const embedded = input.embedded === true;
  const composerElement = embedded ? (input.composerElement ?? null) : null;
  const keybindings = useEffectEvent(() =>
    chatKeybindings(input.keybindings, input.scriptKeybindings),
  );
  // Type-to-focus and command resolution both read it for the same keydown; build it once.
  const shortcutContext = useEffectEvent((event: KeyboardEvent) => {
    let context = shortcutContextByEvent.get(event);
    if (context === undefined) {
      context = input.getShortcutContext(event.target);
      shortcutContextByEvent.set(event, context);
    }
    return context;
  });
  // Runs even while the chat is disabled, so a held or confirmed terminal close never leaks.
  const guardTerminalClose = useEffectEvent((event: KeyboardEvent) => {
    const { keybindings } = input;
    if (preventRepeatedTerminalCloseShortcut(event, keybindings)) {
      event.stopPropagation();
      return true;
    }
    if (input.threadFindActive && event.key === "Escape") return false;
    if (isTerminalCloseConfirmPending() && preventTerminalCloseShortcut(event, keybindings)) {
      event.stopPropagation();
      return true;
    }
    return false;
  });
  const chatActive = useEffectEvent(
    (event: KeyboardEvent) =>
      !(input.threadFindActive && event.key === "Escape") &&
      input.enabled &&
      !isCommandPaletteOpen(),
  );
  const typeToFocusComposer = useEffectEvent((event: KeyboardEvent) => {
    // Cheap checks first: plain typing must not read the shortcut context.
    if (sideChatOwnerFor(event.target) !== null || !shouldTypeToFocusComposer(event)) return false;
    const context = shortcutContext(event);
    if (
      context.terminalFocus ||
      context.modelPickerOpen ||
      input.composerRef.current?.insertTextAtEnd(event.key) !== true
    )
      return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  });
  const chatCommand = useEffectEvent(
    (command: KeybindingCommand, event: KeyboardEvent): CommandHandler | undefined => {
      const inSideChatPane = sideChatOwnerFor(event.target) !== null;
      if (inSideChatPane && !SIDE_CHAT_PANE_COMMANDS.has(command)) return undefined;
      if (isRightPanelShortcutBlockedByContextMenu(command)) return undefined;
      const isBlockedByOpenLayer =
        command === "rightPanel.close" ||
        command === "rightPanel.toggle" ||
        command === "rightPanel.toggleMaximized" ||
        command === "terminal.toggle";
      if (isBlockedByOpenLayer && document.querySelector(OPEN_LAYER) !== null) return undefined;
      // Escape dismisses any open layer, the narrow right panel sheet included, before it stops.
      if (
        command === "thread.stop" &&
        event.key === "Escape" &&
        document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null
      )
        return undefined;
      const run =
        input.commands[command] ??
        composerShortcutCommands(input.composerRef, input.branchToolbarRef)[command] ??
        input.fallback(command);
      if (!run) return undefined;
      return (event) => {
        if (!inSideChatPane) popupOwners.delete(document);
        const terminalFocusOwner = getTerminalFocusOwner();
        const handled = run({ event, terminalFocusOwner });
        if (
          handled === false &&
          (terminalFocusOwner === null ||
            (command !== "terminal.previous" && command !== "terminal.next"))
        )
          return false;
        event.preventDefault();
        event.stopPropagation();
      };
    },
  );
  const dismissFind = useEffectEvent((event: KeyboardEvent, pane: HTMLElement | null) => {
    if (
      event.key !== "Escape" ||
      !input.threadFindActive ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen() ||
      (sideChatOwnerFor(event.target) !== null || isOwnBarePage(pane, event.target)) !== embedded
    )
      return;
    const context = input.getShortcutContext(event.target);
    if (context.terminalFocus || context.previewFocus || context.modelPickerOpen) return;
    // The narrow right panel sheet closes on Escape and ignores defaultPrevented.
    event.preventDefault();
    event.stopPropagation();
    input.closeThreadFind();
  });
  const sideChatActive = useEffectEvent(
    (event: KeyboardEvent, pane: HTMLElement) =>
      !isCommandPaletteOpen() &&
      (isOwnBarePage(pane, event.target) ||
        (sideChatOwnerFor(event.target) === pane && isSideChatCommandTarget(event.target))),
  );
  const sideChatCommand = useEffectEvent(
    (
      command: KeybindingCommand,
      event: KeyboardEvent,
      pane: HTMLElement,
    ): CommandHandler | undefined => {
      let run: ChatShortcutHandler | undefined;
      // A thread pop-out is the only chat in its window, so its stop shortcut stops its thread.
      // Escape still closes find or an open layer first.
      const stopsOwnThread =
        command === "thread.stop" &&
        pane.ownerDocument !== document &&
        !(
          event.key === "Escape" &&
          (input.threadFindActive ||
            pane.ownerDocument.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null)
        );
      if (SIDE_CHAT_OWN_COMMANDS.has(command) || stopsOwnThread) run = input.commands[command];
      else if (
        isInsideComposerFloatingLayer(event.target) ||
        (event.target instanceof Node && composerElement?.contains(event.target))
      ) {
        run = composerShortcutCommands(input.composerRef, input.branchToolbarRef)[command];
      }
      if (!run) return undefined;
      return (event) => {
        if (run({ event, terminalFocusOwner: null }) === false) return false;
        event.preventDefault();
        event.stopPropagation();
      };
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers capture command scopes, popup-owner listeners and pane/window bubble find-dismissal listeners
  useEffect(() => {
    const pane = embedded
      ? (composerElement?.closest<HTMLElement>("[data-side-chat-pane]") ?? null)
      : null;
    const target: Pick<HTMLElement, "addEventListener" | "removeEventListener"> | null = embedded
      ? pane
      : window;
    if (!target) return;
    // A thread pop-out's pane is in its own window, which gets its own keys and focus events.
    const paneWindow = pane?.ownerDocument.defaultView ?? window;
    const hasPaneInWindow = () =>
      [...embeddedPanes].some((other) => other.ownerDocument.defaultView === paneWindow);
    if (pane) {
      if (!hasPaneInWindow()) {
        paneWindow.addEventListener("focusin", onPopupOwnerEvent, true);
        paneWindow.addEventListener("pointerdown", onPopupOwnerEvent, true);
      }
      embeddedPanes.add(pane);
      trackPopupOwner(paneWindow.document.activeElement);
    }
    const scopeOptions = { capture: true, keybindings, context: shortcutContext } as const;
    const disposers = pane
      ? [
          registerCommands((command, event) => sideChatCommand(command, event, pane), {
            ...scopeOptions,
            view: paneWindow,
            when: (event) => sideChatActive(event, pane),
          }),
        ]
      : [
          registerCommands(chatCommand, {
            ...scopeOptions,
            when: chatActive,
            onKeyDown: typeToFocusComposer,
          }),
          // Registered last so it runs first: the guards hold even when the chat is inactive.
          registerCommands({}, { capture: true, onKeyDown: guardTerminalClose }),
        ];
    const onKeyDown = (event: KeyboardEvent) => dismissFind(event, pane);
    // A pop-out's bare page is outside its pane, so its window hears find's Escape.
    const dismissTarget = pane && paneWindow !== window ? paneWindow : target;
    dismissTarget.addEventListener("keydown", onKeyDown);
    return () => {
      for (const dispose of disposers) dispose();
      dismissTarget.removeEventListener("keydown", onKeyDown);
      if (pane) {
        embeddedPanes.delete(pane);
        if (popupOwners.get(pane.ownerDocument) === pane) popupOwners.delete(pane.ownerDocument);
        if (!hasPaneInWindow()) {
          paneWindow.removeEventListener("focusin", onPopupOwnerEvent, true);
          paneWindow.removeEventListener("pointerdown", onPopupOwnerEvent, true);
        }
      }
    };
  }, [composerElement, embedded]);
}

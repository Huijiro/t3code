import type {
  KeybindingCommand,
  KeybindingSequenceStep,
  ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { advanceKeySequence } from "@t3tools/shared/keybindings";

import {
  activeKeySequences,
  type ActiveKeySequence,
  keyDownMatchesShortcut,
  resolveShortcutCommand,
  type ShortcutMatchContext,
} from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerKeybindingsAtom, primaryServerSettingsAtom } from "../state/server";

/** Return `false` to let the next scope handle the event. */
export type CommandHandler = (event: KeyboardEvent) => boolean | void;

export type CommandHandlers = Partial<Record<KeybindingCommand, CommandHandler>>;

/** For scopes whose commands are open-ended, such as project scripts, or depend on the target. */
export type CommandHandlerLookup = (
  command: KeybindingCommand,
  event: KeyboardEvent,
) => CommandHandler | undefined;

export interface CommandScopeOptions {
  /**
   * The window whose keys the scope hears, this page's by default. A thread pop-out's chat is
   * drawn in another window, which gets its own keys.
   */
  readonly view?: Window;
  /** Read at event time; a scope whose guard fails is skipped. */
  readonly when?: (event: KeyboardEvent) => boolean;
  /** When-clause context the dispatcher cannot know (terminalOpen, previewOpen), read at event time. */
  readonly context?: (event: KeyboardEvent) => Partial<ShortcutMatchContext>;
  readonly keybindings?: () => ResolvedKeybindingsConfig;
  /** For shortcuts that are not keybinding commands (Escape, "/"); runs before command lookup. */
  readonly onKeyDown?: CommandHandler;
  /**
   * Run in the capture phase, ahead of focused widgets that consume the key
   * themselves (the terminal encodes Ctrl+Shift+T and stops propagation).
   */
  readonly capture?: boolean;
  /**
   * Hear every bubbling keydown after the scopes ran, with whether one of them
   * (or the page) consumed it. Observers never consume. For listeners that react to keys other
   * scopes may also handle, such as scroll keys.
   */
  readonly observe?: (event: KeyboardEvent, consumed: boolean) => void;
}

interface CommandScope {
  readonly commands: CommandHandlers | CommandHandlerLookup;
  readonly options: CommandScopeOptions;
}

// Within each list the newest scope wins.
const globalScopes: CommandScope[] = [];
const captureScopes: CommandScope[] = [];
const observerScopes: CommandScope[] = [];

function readFocusContext(event: KeyboardEvent): Partial<ShortcutMatchContext> {
  return {
    terminalFocus: isTerminalFocused(),
    previewFocus: isPreviewFocused(),
    editableFocus: isEditableFocused(event.target),
    modelPickerOpen: isModelPickerOpen(),
  };
}

function blockConfirmationShortcut(event: KeyboardEvent): boolean {
  const { target } = event;
  if (!(target instanceof Element) || !target.closest('[role="alertdialog"]')) return false;
  const activatesButton =
    target instanceof HTMLButtonElement &&
    !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) &&
    (event.key === "Enter" || event.key === " ");
  if (!activatesButton) event.preventDefault();
  return true;
}

export function isInsideKeybindingCapture(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-keybinding-capture]") !== null;
}

type KeyDownLookupOptions = Pick<CommandScopeOptions, "context" | "keybindings"> & {
  /** The commands the caller handles; when no binding for the key is one, context is never read. */
  readonly matchCommand?: (command: KeybindingCommand) => boolean;
};

/**
 * The command a keydown resolves to under the dispatcher's focus context. For owners that
 * must decide before or instead of a scope handler, such as releasing a claimed key.
 */
export function commandForKeyDown(
  event: KeyboardEvent,
  options: KeyDownLookupOptions = {},
): KeybindingCommand | null {
  if (event.isComposing || event.keyCode === 229) return null;
  return resolveShortcutCommand(
    event,
    options.keybindings?.() ?? appAtomRegistry.get(primaryServerKeybindingsAtom),
    {
      ...(options.matchCommand ? { matchCommand: options.matchCommand } : {}),
      readContext: () => ({ ...readFocusContext(event), ...options.context?.(event) }),
    },
  );
}

function scopeCommandHandler(scope: CommandScope, event: KeyboardEvent) {
  const { commands } = scope;
  const handlerFor = (command: KeybindingCommand) =>
    typeof commands === "function" ? commands(command, event) : commands[command];
  const command = commandForKeyDown(event, {
    ...scope.options,
    matchCommand: (candidate) => handlerFor(candidate) !== undefined,
  });
  return command === null ? undefined : handlerFor(command);
}

function runScope(scope: CommandScope, event: KeyboardEvent): boolean {
  const { options } = scope;
  if (options.when && !options.when(event)) return false;
  if (options.onKeyDown && options.onKeyDown(event) !== false) return true;
  const handler = scopeCommandHandler(scope, event);
  if (handler === undefined) return false;
  if (blockConfirmationShortcut(event)) return true;
  return handler(event) !== false;
}

/**
 * Whether a bubble-phase command is bound to this keydown, for widgets that would otherwise
 * consume it. Capture scopes have already run (and declined) by the time a widget sees it.
 */
export function hasCommandForKeyDown(event: KeyboardEvent): boolean {
  const view = event.view ?? window;
  return globalScopes.some(
    (scope) =>
      (scope.options.view ?? window) === view &&
      (!scope.options.when || scope.options.when(event)) &&
      scopeCommandHandler(scope, event) !== undefined,
  );
}

const hears = (scope: CommandScope, view: Window) => (scope.options.view ?? window) === view;

function runScopes(scopes: readonly CommandScope[], event: KeyboardEvent, view: Window): boolean {
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    if (event.defaultPrevented) return true;
    const scope = scopes[index];
    if (scope && hears(scope, view) && runScope(scope, event)) return true;
  }
  return false;
}

/** Runs a command a key sequence completed, through the scopes that handle it. */
function dispatchSequenceCommand(
  command: KeybindingCommand,
  event: KeyboardEvent,
  view: Window,
): boolean {
  for (const scopes of [captureScopes, globalScopes]) {
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      const scope = scopes[index];
      if (!scope || !hears(scope, view)) continue;
      if (scope.options.when && !scope.options.when(event)) continue;
      const handler =
        typeof scope.commands === "function"
          ? scope.commands(command, event)
          : scope.commands[command];
      if (handler === undefined) continue;
      if (blockConfirmationShortcut(event)) return true;
      if (handler(event) !== false) return true;
    }
  }
  return false;
}

export interface KeySequenceProgress {
  readonly steps: ReadonlyArray<KeybindingSequenceStep>;
}

interface ArmedKeySequence {
  readonly candidates: ReadonlyArray<ActiveKeySequence>;
  readonly pressed: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

let armedSequence: ArmedKeySequence | null = null;
let sequenceProgress: KeySequenceProgress | null = null;
const sequenceListeners = new Set<() => void>();

function publishSequenceProgress(progress: KeySequenceProgress | null) {
  sequenceProgress = progress;
  for (const listener of sequenceListeners) listener();
}

export function subscribeKeySequenceProgress(listener: () => void): () => void {
  sequenceListeners.add(listener);
  return () => sequenceListeners.delete(listener);
}

export function readKeySequenceProgress(): KeySequenceProgress | null {
  return sequenceProgress;
}

function cancelKeySequence() {
  if (!armedSequence) return;
  clearTimeout(armedSequence.timer);
  armedSequence = null;
  publishSequenceProgress(null);
}

function armKeySequence(candidates: ReadonlyArray<ActiveKeySequence>, pressed: number) {
  if (armedSequence) clearTimeout(armedSequence.timer);
  const timeout = appAtomRegistry.get(primaryServerSettingsAtom).keybindingSequenceTimeoutMs;
  armedSequence = { candidates, pressed, timer: setTimeout(cancelKeySequence, timeout) };
  publishSequenceProgress({ steps: candidates[0]!.sequence.slice(0, pressed) });
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn"]);

function consumeKeyDown(event: KeyboardEvent) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

/**
 * The sequence machine sees every keydown first. Armed, it consumes them all, so a follow key
 * never reaches the composer or another listener; Escape and unbound keys cancel.
 */
function handleKeySequence(event: KeyboardEvent, view: Window): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (armedSequence) {
    if (MODIFIER_KEYS.has(event.key)) return false;
    consumeKeyDown(event);
    if (event.repeat) return true;
    if (event.key === "Escape") {
      cancelKeySequence();
      return true;
    }
    const { candidates, pressed } = armedSequence;
    const outcome = advanceKeySequence(candidates, pressed, (shortcut) =>
      keyDownMatchesShortcut(event, shortcut),
    );
    if (outcome.kind === "armed") armKeySequence(outcome.candidates, pressed + 1);
    else cancelKeySequence();
    if (outcome.kind === "completed")
      dispatchSequenceCommand(outcome.candidate.command, event, view);
    return true;
  }
  // Sequences stay out of the shell, whatever a rule's `when` says.
  if (event.repeat || isTerminalFocused()) return false;
  const keybindings = appAtomRegistry.get(primaryServerKeybindingsAtom);
  const candidates = activeKeySequences(keybindings, { context: readFocusContext(event) });
  if (candidates.length === 0) return false;
  const outcome = advanceKeySequence(candidates, 0, (shortcut) =>
    keyDownMatchesShortcut(event, shortcut),
  );
  if (outcome.kind !== "armed") return false;
  consumeKeyDown(event);
  armKeySequence(outcome.candidates, 1);
  return true;
}

function dispatchCaptureKeyDown(event: KeyboardEvent, view: Window): void {
  if (isInsideKeybindingCapture(event.target)) return;
  if (handleKeySequence(event, view)) return;
  runScopes(captureScopes, event, view);
}

function dispatchKeyDown(event: KeyboardEvent, view: Window): void {
  const consumed = runScopes(globalScopes, event, view) || event.defaultPrevented;
  for (const scope of observerScopes.slice()) {
    if (hears(scope, view)) scope.options.observe?.(event, consumed);
  }
}

const keydownWindows = new WeakSet<Window>();
function ensureKeydownListener(view: Window | undefined) {
  if (typeof window === "undefined") return;
  const target = view ?? window;
  if (keydownWindows.has(target)) return;
  keydownWindows.add(target);
  target.addEventListener("keydown", (event) => dispatchCaptureKeyDown(event, target), true);
  target.addEventListener("keydown", (event) => dispatchKeyDown(event, target));
  // A sequence belongs to the place it started; moving focus or leaving the window ends it.
  target.addEventListener("focusin", cancelKeySequence, true);
  target.addEventListener("blur", cancelKeySequence);
}

function pushScope(list: CommandScope[], scope: CommandScope): () => void {
  ensureKeydownListener(scope.options.view);
  list.push(scope);
  return () => {
    const index = list.lastIndexOf(scope);
    if (index !== -1) list.splice(index, 1);
  };
}

/** App-global commands, registered once at module level or bootstrap. */
export function registerCommands(
  commands: CommandHandlers | CommandHandlerLookup,
  options: CommandScopeOptions = {},
): () => void {
  const scopes = options.observe ? observerScopes : options.capture ? captureScopes : globalScopes;
  return pushScope(scopes, { commands, options });
}

type MenuActionHandler = () => void;
const menuActionHandlers = new Map<string, MenuActionHandler[]>();
let menuActionInstalled = false;

export function dispatchMenuAction(action: string): void {
  const handlers = menuActionHandlers.get(action);
  handlers?.at(-1)?.();
}

function ensureMenuActionListener() {
  if (menuActionInstalled || typeof window === "undefined") return;
  const bridge = window.desktopBridge;
  if (typeof bridge?.onMenuAction !== "function") return;
  menuActionInstalled = true;
  bridge.onMenuAction(dispatchMenuAction);
}

/** Desktop menu actions; the newest handler for an action wins. */
export function registerMenuAction(action: string, handler: MenuActionHandler): () => void {
  ensureMenuActionListener();
  const handlers = menuActionHandlers.get(action) ?? [];
  handlers.push(handler);
  menuActionHandlers.set(action, handlers);
  return () => {
    const index = handlers.lastIndexOf(handler);
    if (index !== -1) handlers.splice(index, 1);
  };
}

// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/crypto-random-uuid -- the terminal app's frame clock and ids live outside Effect
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contract-labels";
import {
  buildModelOptions,
  findModelOption,
  groupByProvider,
  type ModelOption,
  optionDescriptors,
  withOption,
} from "@t3tools/client-runtime/model-options";
import {
  defaultNewThreadModel,
  defaultNewThreadRuntimeMode,
  defaultWorkspaceMode,
  projectSettingsOf,
} from "@t3tools/client-runtime/new-thread-defaults";
import { pullRequestComposerContext } from "@t3tools/client-runtime/pull-request-agent-tasks";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import { type AtomCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import {
  buildMenuItems,
  changeRequestTerminologyFor,
  getGitActionDisabledReason,
  requiresDefaultBranchConfirmation,
  resolveDefaultBranchActionDialogCopy,
  resolveQuickAction,
  vcsActionErrorText,
  vcsActionLabelText,
} from "@t3tools/client-runtime/state/vcs";
import { resolveSnoozePresets } from "@t3tools/client-runtime/state/thread-settled";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type AssetResource,
  CommandId,
  type EnvironmentId,
  type GitStackedAction,
  type KeybindingCommand,
  type RunId,
  MessageId,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type PullRequestContextMetadata,
  type PullRequestListEntry,
  type RuntimeMode,
  type ThreadGroup,
  ThreadId,
  type VcsStatusResult,
} from "@t3tools/contracts";
import { buildTemporaryWorktreeBranchName } from "@t3tools/shared/git";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { nativeLanguageName, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { resolveViewedImageAsset } from "@t3tools/client-runtime/work-log/presentation";
import {
  type ComposerTrigger,
  detectComposerTrigger,
  parseSideChatCommand,
  replaceTextRange,
  serializeComposerFileLink,
} from "@t3tools/shared/composerTrigger";
import { isInsideMarkdownCode } from "@t3tools/shared/composerContextReferences";
import {
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { type Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { getLocale, m, msg, part, plural, select, t } from "gt-i18n";
import {
  drawLines,
  type Frame,
  Input,
  type Key,
  type Line,
  matchesShortcut,
  paint,
  type Rect,
  type StyleInput,
  runApp,
  split,
  type AppOptions as TuiAppOptions,
  Textarea,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";

import { createAtomView } from "./atomBridge.ts";
import {
  createFeedRenderer,
  codeBlocks,
  diffLines,
  entryCopyText,
  entryOpensInApp,
  fileSection,
  entryPagerLines,
  entryPages,
  entryToggles,
  type FeedBand,
  type FeedPicture,
} from "./feed.ts";
import { type Marker, markerGlyph } from "./icons.ts";
import { createDraftStore } from "./drafts.ts";
import { createThreadOutbox, queuedKey, type QueuedThread } from "./outbox.ts";
import {
  isImagePath,
  type LocalImage,
  localImage,
  pastedImages,
  resolvePath,
  uploadImages,
} from "./images.ts";
import { createNotifier, type Notifier } from "./notify.ts";
import {
  type Candidate,
  createKeymap,
  type KeyContext,
  type KeyOutcome,
  sequenceHints,
} from "./keymap.ts";
import { drawHints, drawPanel, drawSpread, type Hint, SPIN_MS, spinner, surface } from "./look.ts";
import { drawPager, openPager, type Pager, pagerKeys } from "./pager.ts";
import { drawPicker, openPicker, type Picker, type PickerItem } from "./picker.ts";
import { drawPicture, type Picture, picture } from "./pictures.ts";
import { pane, shell } from "./primitives.ts";
import { CARD_ID, createRequests, OTHER_ID, type Pending } from "./requests.ts";
import { isLocalEnvironment, ownServerStatusAtom } from "./runtime.ts";
import {
  createThreadMovePlanner,
  type ThreadMoveDestination,
} from "@t3tools/client-runtime/state/thread-order";
import { openInEditor, openLink } from "./editor.ts";
import { applyLanguage, SUPPORTED_LOCALES } from "./i18n/messages.ts";
import { createVim, normalKey, splitsEscape, type VimEditor } from "./vim.ts";
import { shortPaths } from "./links.ts";
import { readSettings, type TuiSettings, writeSettings } from "./settings.ts";
import { buildSidebar, INITIALLY_COLLAPSED, type SidebarRow, threadMarker } from "./sidebar.ts";
import {
  assetEnvironment,
  connectionSummaryAtom,
  environmentSession,
  connectPairingUrl,
  environmentProjects,
  feedAtom,
  localeAtom,
  type FeedView,
  gitEnvironment,
  orchestrationEnvironment,
  pullRequestEnvironment,
  reviewEnvironment,
  serverEnvironment,
  threadDetails,
  threadEnvironment,
  threadKey,
  type ThreadRef,
  projectEnvironment,
  providerWorkspaceSnapshotRefresh,
  threadShells,
  vcsActionManager,
  vcsEnvironment,
} from "./state.ts";

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const RUNTIME_MODES: ReadonlyArray<{ readonly mode: RuntimeMode; readonly label: string }> = [
  { mode: "approval-required", label: msg("Supervised") },
  { mode: "auto-accept-edits", label: msg("Auto-accept edits") },
  { mode: "auto", label: msg("Auto") },
  { mode: "full-access", label: msg("Full access") },
];
const runtimeModeLabel = (mode: RuntimeMode) => {
  const label = RUNTIME_MODES.find((entry) => entry.mode === mode)?.label;
  return label ? m(label) : mode;
};

const UNDO_WINDOW_MS = 5_000;
const NOTICE_MS = 6_000;
const DRAFT_KEY = "draft";

interface NewThreadDraft {
  environmentId: EnvironmentId | null;
  projectId: ProjectId | null;
  modelSelection: ModelSelection | null;
  runtimeMode: RuntimeMode | null;
  interactionMode: ProviderInteractionMode;
  /** The group the thread starts in. */
  group: ThreadGroup | null;
  /** null follows the project's default. */
  workspaceMode?: "local" | "worktree" | null;
  /** The new worktree's base; null takes the checkout's current branch. */
  baseBranch?: string | null;
  /** null follows the project's `newWorktreesStartFromOrigin`. */
  startFromOrigin?: boolean | null;
  /** A pull request the thread starts from, in its own worktree at the PR's head. */
  pullRequest?: {
    readonly reference: string;
    readonly metadata: PullRequestContextMetadata | null;
  } | null;
}

type TargetAction = "settled" | "archived" | "snoozed" | "woke" | "pinned" | "unread";

type Open =
  | { readonly kind: "thread"; readonly ref: ThreadRef }
  | { readonly kind: "draft" }
  | { readonly kind: "queued"; readonly threadId: ThreadId };

const refOf = (thread: EnvironmentThreadShell): ThreadRef => ({
  environmentId: thread.environmentId,
  threadId: thread.id,
});
const keyOf = (thread: EnvironmentThreadShell) => threadKey(refOf(thread));

/** How long ago, in the fewest characters: "now", "5m", "3h", "2d", "6w". */
function age(at: string | null, now: number) {
  if (!at) return "";
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return t({ context: "compact time since, under a minute" })`now`;
  if (minutes < 60) return t`${{ minutes: String(minutes) }}m`;
  if (minutes < 60 * 24) return t`${{ hours: String(Math.floor(minutes / 60)) }}h`;
  if (minutes < 60 * 24 * 14) return t`${{ days: String(Math.floor(minutes / (60 * 24))) }}d`;
  return t`${{ weeks: String(Math.floor(minutes / (60 * 24 * 7))) }}w`;
}

function cut<const S extends ReadonlyArray<number>>(
  rect: Rect,
  direction: "rows" | "columns",
  sizes: S,
): { [K in keyof S]: Rect } {
  return split(rect, direction, [...sizes]) as unknown as { [K in keyof S]: Rect };
}

export interface AppOptions {
  readonly pairingUrl?: string;
  readonly cwd?: string;
  readonly notifier?: Notifier;
}

/** What the app needs from `runApp`'s handle; `createTestApp`'s gives the same with a shim. */
export interface AppHandle {
  readonly frame: Frame;
  focus(id: string): boolean;
  focused(): string;
  redraw(): void;
  stop(): void;
}

export function startApp(options: AppOptions): Promise<number> {
  // A name of its own, so tmux pane-switching bindings (vim-tmux-navigator) can pass keys through.
  process.title = "t3-tui";
  const registry = AtomRegistry.make();
  const notifier = createNotifier();
  const { app, dispose } = mountApp({ ...options, notifier }, registry, runApp);
  notifier.start();
  return app.done().then((code) => {
    notifier.stop();
    dispose();
    registry.dispose();
    return code;
  });
}

/** The app on `registry`, drawn by `run`: tests pass a seeded registry and `createTestApp`. */
const SIDE_ID = "subagent";
/** A side chat's message box, in the right-hand pane. */
const SIDE_COMPOSER_ID = "side-composer";
const CHANGES_ID = "changes";

interface MenuItem {
  readonly label: string;
  readonly detail: string;
  /** The text the word becomes; null for a row that only informs. */
  readonly replacement: string | null;
  readonly run?: () => void;
}

/** A path cut from the front, so its file name stays: "…/src/app.ts". */
const tail = (path: string, columns: number) =>
  widthOf(path) <= columns ? path : `…${path.slice(path.length - Math.max(1, columns - 1))}`;

function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

const ENTRY_COMMANDS = [
  "tui.entry.next",
  "tui.entry.previous",
  "tui.entry.first",
  "tui.entry.last",
  "tui.entry.toggle",
  "tui.entry.open",
  "tui.entry.copy",
  "tui.entry.copyCode",
  "tui.transcript.halfPageDown",
  "tui.transcript.halfPageUp",
  "tui.transcript.pageDown",
  "tui.transcript.pageUp",
  "tui.transcript.lineDown",
  "tui.transcript.lineUp",
] as const satisfies ReadonlyArray<KeybindingCommand>;

const layoutLabel = (layout: TuiSettings["layout"]) =>
  layout === "default"
    ? t`Sidebar and thread`
    : layout === "focus"
      ? t`Focus: tabs, ${{ keys: "alt+1–9" }}`
      : t`Tiles: four threads, ${{ keys: "alt+arrows" }}`;

interface TranscriptView {
  readonly rows: number;
  /** Every line, with the "Loading older…" row when there is one. */
  readonly lines: number;
  /** Each entry's first line. */
  readonly starts: ReadonlyArray<number>;
}

export function mountApp<A extends AppHandle>(
  options: AppOptions,
  registry: AtomRegistry.AtomRegistry,
  run: (options: TuiAppOptions) => A,
) {
  let settings = readSettings();
  let redraw = () => {};
  const atoms = createAtomView(registry, () => redraw());
  // Its laid-out lines hold copy, so a language switch lays them out again.
  let feeds = createFeedRenderer();
  const showLanguage = (language: string) =>
    applyLanguage(language).then(() => {
      feeds = createFeedRenderer();
      registry.set(localeAtom, getLocale());
      redraw();
    });
  void showLanguage(settings.language);
  const outbox = createThreadOutbox(() => redraw());
  const drafts = createDraftStore();
  let savedDrafts = "";

  const ui = {
    open: null as Open | null,
    sidebarKey: null as string | null,
    collapsed: new Set<string>(INITIALLY_COLLAPSED),
    marked: new Set<string>(),
    composer: new Map<string, string>(Object.entries(drafts.loaded.composer)),
    feedCursor: new Map<string, number>(),
    feedOffset: new Map<string, number>(),
    /** Transcripts scrolled by lines (ctrl+d/u, the wheel): the view stays put, not on the cursor. */
    freeScroll: new Set<string>(),
    /** Scrolled by lines down to the end: stays there as output arrives, with nothing selected. */
    pinned: new Set<string>(),
    /** Transcripts focused last frame: leaving one goes back to following its newest output. */
    transcriptFocus: new Set<string>(),
    expanded: new Set<string>(),
    /** A key sequence under way, such as the leader and what follows it. */
    sequence: null as { candidates: ReadonlyArray<Candidate>; pressed: number } | null,
    notice: "",
    picker: null as Picker | null,
    undo: null as { label: string; at: number; run: () => Promise<unknown> } | null,
    draft: drafts.loaded.draft as NewThreadDraft | null,
    heldSwitches: new Map<string, ModelSelection>(),
    /** What the open thread was last marked seen for: "opened", or a finished turn. */
    visited: new Map<string, string>(),
    pairingUrl: "",
    pairing: false,
    loadingOlder: new Set<string>(),
    markersBefore: null as Map<string, Marker | null> | null,
    pager: null as Pager | null,
    /** Tiles layout: the open thread fills the screen until Alt+z again. */
    zoomed: false,
    /** Threads closed out of the tabs and tiles; the palette brings them back. */
    closedTiles: new Set<string>(),
    /** Each running thread's settings as its run started, to mark what changes for the next turn. */
    runSettings: new Map<string, string[]>(),
    /** A subagent of the open thread, shown read-only beside it. */
    side: null as ThreadRef | null,
    /** The changes panel: open until closed, across threads. */
    changesOpen: false,
    /** Which tab the right pane shows when a subagent is open too. */
    rightTab: "changes" as "changes" | "subagent",
    changesCursor: 0,
    /** Images waiting in each message box, by its draft key. */
    images: new Map<string, ReadonlyArray<LocalImage>>(),
    /** The composer menu's word and highlighted row, and a word whose menu Esc hid. */
    menuFor: "",
    menuIndex: 0,
    menuDismissed: "",
    /** The `@` query typed, and the one searched once typing paused. */
    pathWanted: "",
    pathQuery: "",
    pathTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    changesView: "uncommitted" as "uncommitted" | "branch" | "turns",
    /** The turn whose files the Turns view lists. */
    expandedTurn: null as number | null,
    /** Tiles zoomed to make room for the panel, so closing it un-zooms them. */
    changesZoomed: false,
    /** Focus the panel once it's drawn. */
    focusChanges: false,
    /** The main area's width last frame, to tell whether the panel fits. */
    mainColumns: 0,
    /** Earlier runs opened from their "Worked for …" fold; new sets, so the feed's cache sees a change. */
    expandedRuns: new Set<RunId>() as ReadonlySet<RunId>,
    /** Tool groups opened past their "show more" row. */
    expandedGroups: new Set<string>() as ReadonlySet<string>,
    composerFocused: false,
    /** The composer was focused last frame: focusing it again starts in insert mode. */
    lastComposer: null as string | null,
    vim: createVim(),
    noticeAt: 0,
  };

  // The latest frame's derived lists, for key handlers between frames.
  let threads: ReadonlyArray<EnvironmentThreadShell> = [];
  let connectedEnvironments = new Set<EnvironmentId>();
  let sidebarRows: ReadonlyArray<SidebarRow> = [];
  let order: ReadonlyArray<EnvironmentThreadShell> = [];
  let pending: Pending[] = [];
  /** Whether the last frame showed work going on, so the next one comes soon. */
  let animating = false;

  let app: A | null = null;
  /** The composer's text field, from its latest frame, for vim's normal-mode keys. */
  let composerEditor: VimEditor | null = null;
  /** The composer drawn last, to put a picked mention or command into its text. */
  let composerPart: {
    readonly state: { cursor: number };
    readonly api: { setValue: (value: string) => void };
  } | null = null;
  /** The menu under the word being typed, while there is one; its keys come before the composer's. */
  let composerMenu: {
    readonly draftKey: string;
    readonly trigger: ComposerTrigger;
    readonly items: ReadonlyArray<MenuItem>;
  } | null = null;

  const notice = (message: string) => {
    ui.notice = message;
    ui.noticeAt = Date.now();
    redraw();
  };
  const isFocused = (id: string) => {
    const focused = app?.focused() ?? "";
    return focused === id || focused.startsWith(`${id}/`);
  };
  const focus = (id: string) => queueMicrotask(() => app?.focus(id));

  const requests = createRequests({
    registry,
    notice,
    focus,
    isFocused,
    leaveCard: () => focus("composer"),
  });

  const openThread = (): EnvironmentThreadShell | null =>
    ui.open?.kind === "thread"
      ? (threads.find(
          (thread) => keyOf(thread) === threadKey((ui.open as { ref: ThreadRef }).ref),
        ) ?? null)
      : null;

  /**
   * Marks the open thread seen when you open it and when a turn finishes while you watch. Waits
   * for the connection: the cache draws threads before it is up. Retries when a visit fails.
   */
  function visitWhenConnected(
    thread: EnvironmentThreadShell,
    marker: Marker | null,
    connected: boolean,
  ) {
    const key = keyOf(thread);
    const wanted = marker === "done" ? `done:${thread.updatedAt}` : "opened";
    const visited = ui.visited.get(key);
    if (!connected || visited === wanted || visited === "sending") return;
    if (visited !== undefined && wanted === "opened") return;
    ui.visited.set(key, "sending");
    void runAtomCommand(
      registry,
      threadEnvironment.visit,
      {
        environmentId: thread.environmentId,
        input: { threadId: thread.id, visitedAt: new Date().toISOString(), opened: true },
      },
      { reportFailure: false },
    ).then((result) => {
      if (result._tag === "Success") ui.visited.set(key, wanted);
      else ui.visited.delete(key);
    });
  }

  const parentOf = (thread: EnvironmentThreadShell) => {
    const parentId = thread.lineage.parentThreadId;
    const beside = thread.lineage.relationshipToParent === "subagent" || thread.lineage.sideChat;
    if (parentId == null || !beside) return null;
    return (
      threads.find((t) => t.environmentId === thread.environmentId && t.id === parentId) ?? null
    );
  };

  const sideThread = (): EnvironmentThreadShell | null => {
    const side = ui.side;
    if (side === null) return null;
    return threads.find((thread) => keyOf(thread) === threadKey(side)) ?? null;
  };

  /** Opens a thread; a subagent opens beside its parent, which takes the main pane. */
  function show(thread: EnvironmentThreadShell) {
    const parent = parentOf(thread);
    if (parent) {
      ui.open = { kind: "thread", ref: refOf(parent) };
      ui.side = refOf(thread);
      ui.rightTab = "subagent";
    } else {
      ui.open = { kind: "thread", ref: refOf(thread) };
      const side = sideThread();
      if (side && parentOf(side) !== thread) ui.side = null;
    }
    ui.sidebarKey = keyOf(thread);
    ui.visited.delete(keyOf(thread));
    redraw();
  }

  function config(environmentId: EnvironmentId | null) {
    return environmentId === null
      ? null
      : registry.get(serverEnvironment.configValueAtom(environmentId));
  }

  function project(environmentId: EnvironmentId | null, projectId: ProjectId | null) {
    return environmentId === null || projectId === null
      ? null
      : registry.get(environmentProjects.projectAtom({ environmentId, projectId }));
  }

  /** The project holding the folder `t3 tui` started in, else the one used last. */
  function startingProject(): EnvironmentProject | null {
    const projects = registry.get(environmentProjects.projectsAtom);
    const cwd = options.cwd;
    const containing = cwd
      ? projects
          .filter(
            (candidate) =>
              cwd === candidate.workspaceRoot || cwd.startsWith(`${candidate.workspaceRoot}/`),
          )
          .sort((a, b) => b.workspaceRoot.length - a.workspaceRoot.length)[0]
      : undefined;
    if (containing) return containing;
    const last = openThread() ?? order[0];
    return last ? project(last.environmentId, last.projectId) : (projects[0] ?? null);
  }

  function beginDraft(previous?: NewThreadDraft | null) {
    const start = previous?.projectId ? null : startingProject();
    ui.draft = {
      environmentId: previous?.environmentId ?? start?.environmentId ?? null,
      projectId: previous?.projectId ?? start?.id ?? null,
      modelSelection: previous?.modelSelection ?? null,
      runtimeMode: previous?.runtimeMode ?? null,
      interactionMode: previous?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
      group: previous?.group ?? null,
      workspaceMode: previous?.workspaceMode ?? null,
      baseBranch: previous?.baseBranch ?? null,
      startFromOrigin: previous?.startFromOrigin ?? null,
      pullRequest: null,
    };
    ui.open = { kind: "draft" };
    focus("composer");
    redraw();
  }

  /** The project's branches, read while a draft or its branch picker shows them. */
  function projectRefs(target: EnvironmentProject | null) {
    if (target === null || target.workspaceRoot === "") return null;
    const result = atoms.get(
      vcsEnvironment.listRefs({
        environmentId: target.environmentId,
        input: { cwd: target.workspaceRoot, refKind: "local", limit: 200 },
      }),
    );
    return AsyncResult.getOrElse(result, () => null);
  }

  /** A typed pull request reference, looked up for its number and title. */
  function resolvedPullRequest(
    target: EnvironmentProject | null,
    pullRequest: NewThreadDraft["pullRequest"],
  ): PullRequestContextMetadata | null {
    if (!pullRequest) return null;
    if (pullRequest.metadata || target === null) return pullRequest.metadata;
    const result = atoms.get(
      gitEnvironment.pullRequestResolution({
        environmentId: target.environmentId,
        input: { cwd: target.workspaceRoot, reference: pullRequest.reference },
      }),
    );
    const found = AsyncResult.getOrElse(result, () => null)?.pullRequest;
    return found ? { ...found, isDraft: false } : null;
  }

  function draftSettings(draft: NewThreadDraft) {
    const draftProject = project(draft.environmentId, draft.projectId);
    const draftConfig = config(draft.environmentId);
    const refs = projectRefs(draftProject);
    const currentBranch = refs?.refs.find((ref) => ref.current)?.name ?? null;
    const workspaceMode: "local" | "worktree" = draft.pullRequest
      ? "worktree"
      : refs?.isRepo === false
        ? "local"
        : (draft.workspaceMode ?? defaultWorkspaceMode(draftConfig, draftProject));
    return {
      project: draftProject,
      config: draftConfig,
      model: draft.modelSelection ?? defaultNewThreadModel(draftConfig, draftProject),
      runtimeMode: draft.runtimeMode ?? defaultNewThreadRuntimeMode(draftConfig, draftProject),
      pullRequest: resolvedPullRequest(draftProject, draft.pullRequest),
      /** null until the project's branches are read; false for a folder outside Git. */
      isRepo: refs?.isRepo ?? null,
      workspaceMode,
      baseBranch: draft.baseBranch ?? currentBranch,
      startFromOrigin:
        refs?.isRepo !== false &&
        (draft.startFromOrigin ??
          projectSettingsOf(draftConfig, draftProject).newWorktreesStartFromOrigin),
    };
  }

  /** Where a draft runs, in a few words: "this checkout", "new worktree off main", "PR #12". */
  function workspaceLabel(draft: NewThreadDraft, resolved: ReturnType<typeof draftSettings>) {
    if (draft.pullRequest) {
      const pr = resolved.pullRequest;
      return pr
        ? t`PR #${{ number: String(pr.number) }} · ${{ title: pr.title }}`
        : t`PR ${{ reference: draft.pullRequest.reference }}`;
    }
    if (resolved.workspaceMode === "local") {
      return resolved.isRepo === false ? t`project folder (not Git)` : t`this checkout`;
    }
    const base = resolved.baseBranch;
    if (base === null) {
      return resolved.startFromOrigin
        ? t`new worktree off the current branch, fresh from the remote`
        : t`new worktree off the current branch`;
    }
    return resolved.startFromOrigin
      ? t`new worktree off ${{ base }}, fresh from the remote`
      : t`new worktree off ${{ base }}`;
  }

  async function sendDraft(message: string, keepDrafting: boolean) {
    const draft = ui.draft;
    if (draft === null) return;
    if (parseSideChatCommand(message)) {
      ui.composer.set(DRAFT_KEY, message);
      notice(t`Side chats start after the first message.`);
      return;
    }
    const resolved = draftSettings(draft);
    if (draft.environmentId === null || resolved.project === null) {
      notice(t`Choose a project first: ${{ shortcut: "leader o" }}.`);
      return;
    }
    if (resolved.model === null) {
      notice(t`No model is available on this machine.`);
      return;
    }
    const environmentId = draft.environmentId;
    const item: QueuedThread = {
      environmentId,
      projectId: resolved.project.id,
      threadId: ThreadId.make(crypto.randomUUID()),
      messageId: MessageId.make(crypto.randomUUID()),
      title: deriveThreadTitleSeed({ text: message, attachments: [] }, m),
      ...(ui.images.get(DRAFT_KEY)?.length ? { images: ui.images.get(DRAFT_KEY) } : {}),
      text: message,
      modelSelection: resolved.model,
      runtimeMode: resolved.runtimeMode,
      interactionMode: draft.interactionMode,
      group: draft.group && groupsEnabled(environmentId) ? draft.group : null,
      createdAt: new Date().toISOString(),
      ...(draft.pullRequest
        ? {
            pullRequest: {
              projectCwd: resolved.project.workspaceRoot,
              reference: draft.pullRequest.reference,
              metadata: resolved.pullRequest,
            },
          }
        : resolved.workspaceMode === "worktree"
          ? {
              worktree: {
                projectCwd: resolved.project.workspaceRoot,
                baseBranch: resolved.baseBranch ?? "HEAD",
                startFromOrigin: resolved.startFromOrigin,
              },
            }
          : {}),
      error: null,
    };
    // The queue first, so a send survives a lost connection or a closed TUI.
    outbox.add(item);
    ui.composer.set(DRAFT_KEY, "");
    ui.images.delete(DRAFT_KEY);
    const connected = connectedEnvironments.has(environmentId);
    if (keepDrafting) beginDraft(draft);
    else if (connected) {
      ui.open = { kind: "thread", ref: { environmentId, threadId: item.threadId } };
      ui.sidebarKey = threadKey({ environmentId, threadId: item.threadId });
    } else {
      ui.open = { kind: "queued", threadId: item.threadId };
      ui.sidebarKey = queuedKey(item);
    }
    if (connected) void deliver(item);
    else {
      notice(t`Queued: it starts when the machine is back.`);
      if (!keepDrafting) focus("transcript");
    }
  }

  const delivering = new Set<ThreadId>();

  /** Starts a queued thread. Its ids are fixed, so a retry can't start it twice. */
  async function deliver(item: QueuedThread) {
    if (delivering.has(item.threadId)) return;
    delivering.add(item.threadId);
    const refuse = (error: string) => {
      delivering.delete(item.threadId);
      // Offline again: it waits for the next connection. Otherwise the machine refused it.
      if (connectedEnvironments.has(item.environmentId)) {
        outbox.update(item.threadId, { error });
        notice(
          t`"${{ title: truncate(item.title, 30) }}" could not start · ${{ shortcut: "r" }} retries it`,
        );
      }
      redraw();
    };
    let checkout: { readonly branch: string; readonly worktreePath: string } | null = null;
    let pullRequest = item.pullRequest?.metadata ?? null;
    if (item.pullRequest) {
      const prepared = await runAtomCommand(
        registry,
        gitEnvironment.preparePullRequestThread,
        {
          environmentId: item.environmentId,
          input: {
            cwd: item.pullRequest.projectCwd,
            reference: item.pullRequest.reference,
            mode: "worktree",
          },
        },
        { reportFailure: false },
      );
      if (prepared._tag !== "Success") return refuse(t`The pull request could not be checked out.`);
      if (!prepared.value.worktreePath || !prepared.value.isOnPullRequestHead) {
        return refuse(
          t`The PR's worktree has local changes and could not move to the PR's head. Resolve them, then retry.`,
        );
      }
      checkout = { branch: prepared.value.branch, worktreePath: prepared.value.worktreePath };
      pullRequest ??= { ...prepared.value.pullRequest, isDraft: false };
    }
    let attachments: Awaited<ReturnType<typeof uploadImages>> = [];
    try {
      attachments = await uploadImages(item.images ?? []);
    } catch {
      return refuse(t`An attached image could not be read anymore.`);
    }
    const result = await runAtomCommand(
      registry,
      threadEnvironment.startTurn,
      {
        environmentId: item.environmentId,
        input: {
          threadId: item.threadId,
          message: {
            messageId: item.messageId,
            role: "user",
            text: item.text,
            attachments,
            ...(pullRequest
              ? {
                  context: {
                    version: 1 as const,
                    records: [pullRequestComposerContext(pullRequest, crypto.randomUUID())],
                  },
                }
              : {}),
          },
          modelSelection: item.modelSelection,
          titleSeed: item.title,
          runtimeMode: item.runtimeMode,
          interactionMode: item.interactionMode,
          bootstrap: {
            createThread: {
              projectId: item.projectId,
              title: item.title,
              modelSelection: item.modelSelection,
              runtimeMode: item.runtimeMode,
              interactionMode: item.interactionMode,
              branch: checkout?.branch ?? null,
              worktreePath: checkout?.worktreePath ?? null,
              createdAt: item.createdAt,
              ...(item.group ? { group: item.group } : {}),
            },
            ...(item.worktree
              ? {
                  prepareWorktree: {
                    projectCwd: item.worktree.projectCwd,
                    baseBranch: item.worktree.baseBranch,
                    branch: buildTemporaryWorktreeBranchName(randomHex),
                    ...(item.worktree.startFromOrigin ? { startFromOrigin: true } : {}),
                  },
                  runSetupScript: true,
                }
              : {}),
          },
          createdAt: item.createdAt,
        },
      },
      { reportFailure: false },
    );
    if (result._tag !== "Success") return refuse(t`The machine refused to start it.`);
    delivering.delete(item.threadId);
    started(item);
    redraw();
  }

  function started(item: QueuedThread) {
    outbox.remove(item.threadId);
    if (ui.open?.kind === "queued" && ui.open.threadId === item.threadId) {
      ui.open = {
        kind: "thread",
        ref: { environmentId: item.environmentId, threadId: item.threadId },
      };
    }
  }

  /**
   * Each frame: says when a thread starts to need the user or a run ends, in the app for other
   * threads and on the desktop while the terminal is in the background. A thread coming back from
   * offline is not news: its request or result was there before.
   */
  function watchAttention() {
    const now = new Date().toISOString();
    const openKey = ui.open?.kind === "thread" ? threadKey(ui.open.ref) : null;
    const before = ui.markersBefore;
    const markers = new Map(
      order.map((thread) => [keyOf(thread), threadMarker(thread, now).marker]),
    );
    ui.markersBefore = markers;
    if (before === null) return;
    for (const thread of order) {
      const key = keyOf(thread);
      const marker = markers.get(key) ?? null;
      const was = before.get(key);
      if (marker === was || was === undefined || was === "offline") continue;
      const title = truncate(thread.title, 60);
      if (marker === "needs") {
        if (key !== openKey) {
          ui.notice = t`"${{ title: truncate(thread.title, 30) }}" needs you · ${{ shortcut: "leader n" }} goes there`;
          ui.noticeAt = Date.now();
        }
        if (settings.notifications) options.notifier?.send("T3 Code", t`${{ title }} needs you`);
      } else if (
        was === "working" &&
        (marker === null || marker === "done" || marker === "failed")
      ) {
        // The open thread is seen as it finishes, so it ends without a marker.
        if (settings.notifications)
          options.notifier?.send(
            "T3 Code",
            marker === "failed" ? t`${{ title }} failed` : t`${{ title }} finished`,
          );
      }
    }
  }

  /** Each frame: start what waits for a machine that is now connected; drop what has started. */
  function drainOutbox() {
    for (const item of outbox.list()) {
      const exists = threads.some(
        (thread) => thread.environmentId === item.environmentId && thread.id === item.threadId,
      );
      if (exists) {
        started(item);
        continue;
      }
      if (item.error === null && connectedEnvironments.has(item.environmentId)) void deliver(item);
    }
  }

  function queuedItem(threadId: ThreadId) {
    return outbox.list().find((item) => item.threadId === threadId) ?? null;
  }

  function retryQueued(item: QueuedThread) {
    outbox.update(item.threadId, { error: null });
    if (connectedEnvironments.has(item.environmentId)) void deliver({ ...item, error: null });
    else notice(t`It starts when the machine is back.`);
  }

  /** Back into a draft with its settings and text, out of the queue. */
  function editQueued(item: QueuedThread) {
    outbox.remove(item.threadId);
    ui.draft = {
      environmentId: item.environmentId,
      projectId: item.projectId,
      modelSelection: item.modelSelection,
      runtimeMode: item.runtimeMode,
      interactionMode: item.interactionMode,
      group: item.group,
    };
    ui.composer.set(DRAFT_KEY, item.text);
    ui.open = { kind: "draft" };
    focus("composer");
  }

  function discardQueued(item: QueuedThread) {
    outbox.remove(item.threadId);
    ui.open = null;
    ui.undo = {
      label: t`Discarded "${{ title: truncate(item.title, 30) }}"`,
      at: Date.now(),
      run: async () => outbox.add(item),
    };
    notice(
      t`Discarded "${{ title: truncate(item.title, 30) }}" · ${{ shortcut: "leader u" }} undoes`,
    );
  }

  /** Why `thread` can't start a side chat, or null: they don't nest, and need a server that forks. */
  function sideChatUnavailable(thread: EnvironmentThreadShell): string | null {
    if (thread.lineage.sideChat) return t`Side chats can't start side chats.`;
    if (thread.lineage.relationshipToParent === "subagent") {
      return t`Subagent threads can't start side chats.`;
    }
    const capabilities = config(thread.environmentId)?.environment.capabilities;
    if (!capabilities) return t`Side chats aren't ready yet. Try again in a moment.`;
    if (capabilities.sideChats !== true) {
      return t`Update this machine's ${{ product: "T3 Code" }} server to use side chats.`;
    }
    return null;
  }

  /** The open thread's side chats, newest first. */
  function sideChatsOfOpen(): ReadonlyArray<EnvironmentThreadShell> {
    const open = openThread();
    if (!open) return [];
    return [...atoms.get(threadShells.sideChatsAtom(refOf(open)))].reverse();
  }

  /** Opens a side chat beside its thread, as the desktop app's side panel does. */
  function openSideChat(chat: EnvironmentThreadShell, write: boolean) {
    ui.side = refOf(chat);
    ui.rightTab = "subagent";
    focus(write ? SIDE_COMPOSER_ID : SIDE_ID);
  }

  function sideChatsPicker() {
    const thread = openThread();
    if (!thread) return notice(t`Open a thread first.`);
    const chats = sideChatsOfOpen();
    if (chats.length === 0) {
      return notice(t`No side chats yet. Send ${{ command: "/btw" }} and a question to start one.`);
    }
    ui.picker = openPicker(
      t`Side chats`,
      chats.map((chat) => ({ value: keyOf(chat), label: chat.title })),
      (value) => {
        const chat = chats.find((each) => keyOf(each) === value);
        if (chat) openSideChat(chat, false);
      },
    );
  }

  /**
   * `/btw` or `/side`, as web and mobile do it: forks the thread into a side chat that knows the
   * conversation so far, sends the question there and opens it. The thread itself is untouched.
   */
  async function startSideChat(thread: EnvironmentThreadShell, prompt: string, typed: string) {
    const draftKey = keyOf(thread);
    const restore = (why: string) => {
      if (!ui.composer.get(draftKey)) ui.composer.set(draftKey, typed);
      notice(why);
      redraw();
    };
    const unavailable = sideChatUnavailable(thread);
    if (unavailable) return restore(unavailable);
    if (!prompt) return restore(t`Type the question after ${{ command: "/btw" }}, then send it.`);
    let attachments: Awaited<ReturnType<typeof uploadImages>> = [];
    try {
      attachments = await uploadImages(ui.images.get(draftKey) ?? []);
    } catch {
      return restore(t`An attached image could not be read; the side chat was not started.`);
    }
    const environmentId = thread.environmentId;
    const targetThreadId = ThreadId.make(crypto.randomUUID());
    notice(t`Starting a side chat…`);
    const fork = await runAtomCommand(
      registry,
      threadEnvironment.forkSideChat,
      {
        environmentId,
        input: {
          commandId: CommandId.make(crypto.randomUUID()),
          sourceThreadId: thread.id,
          targetThreadId,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- the stored thread title, English as web names it
          title: "Side chat",
        },
      },
      { reportFailure: false },
    );
    if (fork._tag !== "Success") return restore(t`Could not start a side chat.`);
    ui.images.delete(draftKey);
    const turn = await runAtomCommand(
      registry,
      threadEnvironment.startTurn,
      {
        environmentId,
        input: {
          threadId: targetThreadId,
          message: {
            messageId: MessageId.make(crypto.randomUUID()),
            role: "user",
            text: prompt,
            attachments,
          },
          modelSelection: ui.heldSwitches.get(draftKey) ?? thread.modelSelection,
          titleSeed: deriveThreadTitleSeed({ text: prompt, attachments: [] }, m),
          runtimeMode: thread.runtimeMode,
          interactionMode: "default",
          createdAt: new Date().toISOString(),
          resendUntilAnswered: true,
        },
      },
      { reportFailure: false },
    );
    if (turn._tag !== "Success") {
      // Drops the empty side chat a failed start leaves behind.
      void runAtomCommand(
        registry,
        threadEnvironment.delete,
        { environmentId, input: { threadId: targetThreadId, onlyIfUnused: true } },
        { reportFailure: false },
      );
      return restore(t`The side chat was created, but the question was not sent.`);
    }
    ui.side = { environmentId, threadId: targetThreadId };
    ui.rightTab = "subagent";
    focus(SIDE_COMPOSER_ID);
    notice(
      t`Side chat started beside the thread. ${{ shortcut: "Leader b" }} lists its side chats.`,
    );
    redraw();
  }

  async function send(thread: EnvironmentThreadShell, message: string) {
    const sideChat = parseSideChatCommand(message);
    if (sideChat) return startSideChat(thread, sideChat.prompt, message);
    followLatest(keyOf(thread));
    // With an approval waiting, a message denies it and is the feedback, as on mobile.
    const approval = pending.find(
      (request): request is Extract<Pending, { kind: "approval" }> =>
        request.kind === "approval" && request.thread.id === thread.id,
    );
    if (approval) {
      await requests.answerApproval(
        approval,
        "decline",
        approval.approval.supportsFeedback ? message : undefined,
      );
      if (approval.approval.supportsFeedback) return;
    }
    const draftKey = keyOf(thread);
    const images = ui.images.get(draftKey) ?? [];
    let attachments: Awaited<ReturnType<typeof uploadImages>> = [];
    try {
      attachments = await uploadImages(images);
    } catch {
      if (!ui.composer.get(draftKey)) ui.composer.set(draftKey, message);
      notice(t`An attached image could not be read; the message was not sent.`);
      return;
    }
    ui.images.delete(draftKey);
    const result = await runAtomCommand(registry, threadEnvironment.startTurn, {
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        message: {
          messageId: MessageId.make(crypto.randomUUID()),
          role: "user",
          text: message,
          attachments,
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
      },
    });
    if (result._tag !== "Success") notice(t`The message was not sent.`);
  }

  async function interrupt() {
    const thread = openThread();
    if (!thread) return;
    const result = await runAtomCommand(registry, threadEnvironment.interruptTurn, {
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    });
    notice(result._tag === "Success" ? t`Interrupted.` : t`Interrupting failed.`);
  }

  /** The threads a leader action applies to: marked rows, the highlighted row or group, or the open thread. */
  function targets(): EnvironmentThreadShell[] {
    if (isFocused("sidebar")) {
      if (ui.marked.size > 0) return threads.filter((thread) => ui.marked.has(keyOf(thread)));
      const row = sidebarRows.find((candidate) => candidate.key === ui.sidebarKey);
      if (row?.kind === "thread") return [row.shell];
      if (row?.kind === "group") return [...row.threads];
      return [];
    }
    const thread = openThread();
    return thread ? [thread] : [];
  }

  /**
   * What web's right-click menu offers for a thread, as far as a terminal can: pin, settle and
   * the rest act on every target, the rest on the first.
   */
  function threadMenu() {
    const chosen = targets();
    const thread = chosen[0];
    if (!thread) {
      notice(t`No thread here.`);
      return;
    }
    const many = chosen.length > 1;
    const one = (detail?: string) =>
      many ? { unavailable: t`Acts on one thread` } : detail ? { detail } : {};
    const section = sidebarRows.find((row) => row.kind === "thread" && row.shell === thread) as
      | Extract<SidebarRow, { kind: "thread" }>
      | undefined;
    const path =
      thread.worktreePath ?? project(thread.environmentId, thread.projectId)?.workspaceRoot;
    const items: PickerItem[] = [
      { value: "rename", label: t`Rename…`, ...one() },
      {
        value: "regenerate",
        label: thread.titleRegeneration != null ? t`Regenerating title…` : t`Regenerate title`,
        ...(thread.titleRegeneration != null ? { unavailable: t`Already under way` } : one()),
      },
      {
        value: "pin",
        label:
          thread.pinnedAt != null ? t({ context: "verb" })`Unpin` : t({ context: "verb" })`Pin`,
      },
      section?.section === "settled"
        ? { value: "wake", label: t({ context: "verb, a thread" })`Un-settle` }
        : { value: "settle", label: t({ context: "verb, a thread" })`Settle` },
      section?.section === "snoozed"
        ? { value: "wake", label: t({ context: "verb, a snoozed thread" })`Wake` }
        : { value: "snooze", label: t({ context: "verb" })`Snooze…` },
      { value: "unread", label: t`Mark unread` },
      ...(groupsEnabled(thread.environmentId)
        ? [{ value: "group", label: thread.group ? t`Move to group…` : t`Add to group…` }]
        : []),
      {
        value: "copy-id",
        label: t`Copy thread ID`,
        group: t({ context: "menu heading" })`Copy`,
        ...one(thread.id),
      },
      ...(thread.branch
        ? [
            {
              value: "copy-branch",
              label: t`Copy branch`,
              group: t({ context: "menu heading" })`Copy`,
              ...one(thread.branch),
            },
          ]
        : []),
      ...(path
        ? [
            {
              value: "copy-path",
              label: t`Copy path`,
              group: t({ context: "menu heading" })`Copy`,
              ...one(shortPaths(path)),
            },
          ]
        : []),
      {
        value: "archive",
        label: t({ context: "verb" })`Archive`,
        group: t({ context: "menu heading" })`Remove`,
      },
      {
        value: "delete",
        label: t({ context: "verb" })`Delete…`,
        group: t({ context: "menu heading" })`Remove`,
      },
    ];
    const copy = (text: string) => {
      app!.frame.copy(text);
      notice(t`Copied ${{ text }}`);
    };
    const count = chosen.length;
    ui.picker = openPicker(
      many
        ? t`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`
        : truncate(thread.title, 50),
      items,
      (value) => {
        switch (value) {
          case "rename":
            return renamePicker(thread);
          case "regenerate":
            return void regenerateTitle(thread);
          case "pin":
            return void pin();
          case "settle":
            return void settle();
          case "wake":
            return void wake();
          case "snooze":
            return snooze();
          case "unread":
            return void forEachTarget("unread", (target) =>
              command(threadEnvironment.markUnread, target, {}),
            );
          case "group":
            return groupMenu();
          case "copy-id":
            return copy(thread.id);
          case "copy-branch":
            return copy(thread.branch ?? "");
          case "copy-path":
            return copy(path ?? "");
          case "archive":
            return void archive();
          case "delete":
            return confirmDelete(chosen);
        }
      },
    );
  }

  function renamePicker(thread: EnvironmentThreadShell) {
    ui.picker = openPicker(t`Rename · type the new title`, [], () => {}, undefined, {
      filter: thread.title,
      create: {
        label: (text) => t`Rename to "${{ text }}"`,
        run: (text) => {
          if (!text || text === thread.title) return;
          void command(threadEnvironment.updateMetadata, thread, { title: text }).then((result) => {
            if (result._tag !== "Success") notice(t`Renaming the thread failed.`);
          });
        },
      },
    });
  }

  async function regenerateTitle(thread: EnvironmentThreadShell) {
    notice(t`Regenerating the title…`);
    const result = await command(threadEnvironment.regenerateTitle, thread, {});
    notice(result._tag === "Success" ? t`Title regenerated.` : t`Regenerating the title failed.`);
  }

  function confirmDelete(chosen: ReadonlyArray<EnvironmentThreadShell>) {
    const count = chosen.length;
    ui.picker = openPicker(
      count === 1
        ? t`Delete "${{ title: truncate(chosen[0]!.title, 40) }}"? Its history is cleared for good.`
        : t`Delete ${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}? Its history is cleared for good.`,
      [
        { value: "keep", label: t({ context: "verb, answer to delete" })`Keep` },
        { value: "delete", label: t({ context: "verb" })`Delete` },
      ],
      async (value) => {
        if (value !== "delete") return;
        const results = await Promise.all(
          chosen.map((thread) => command(threadEnvironment.delete, thread, {})),
        );
        const failed = results.filter((result) => result._tag !== "Success").length;
        ui.marked.clear();
        notice(
          failed > 0
            ? t`${{ failed: String(failed) }} of ${{ total: String(count) }} could not be deleted.`
            : t`Deleted.`,
        );
      },
    );
  }

  function groupsEnabled(environmentId: EnvironmentId | null) {
    return config(environmentId)?.settings.threadGroupsEnabled === true;
  }

  /** Moves threads into or out of groups. A thread that changed group meanwhile keeps its newer one. */
  async function setGroups(
    chosen: ReadonlyArray<EnvironmentThreadShell>,
    group: ThreadGroup | null,
  ) {
    const results = await Promise.all(
      chosen.map((thread) =>
        command(threadEnvironment.setGroup, thread, { group, expectedGroup: thread.group ?? null }),
      ),
    );
    ui.marked.clear();
    const failed = results.filter((result) => result._tag !== "Success").length;
    if (failed > 0) {
      const count = chosen.length;
      notice(
        t`${{ failed: String(failed) }} of ${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })} could not be updated.`,
      );
    }
  }

  /** Every group by name; typing a name a group has joins it, since two groups with one name are hard to tell apart. */
  function allGroups() {
    return [...threadGroups(threads).values()]
      .map((members) => members[0]!.group!)
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }

  function groupNamed(name: string) {
    return (
      allGroups().find((group) => group.name.toLowerCase() === name.toLowerCase()) ?? {
        id: crypto.randomUUID(),
        name,
      }
    );
  }

  function groupMenu() {
    const draft = ui.open?.kind === "draft" && !isFocused("sidebar") ? ui.draft : null;
    if (draft) {
      if (!groupsEnabled(draft.environmentId)) {
        notice(t`Thread groups are off on this machine. Turn them on in Settings.`);
        return;
      }
      ui.picker = openPicker(
        t`Start the thread in`,
        [
          ...allGroups().map((group) => ({ value: group.id, label: group.name })),
          { value: "", label: t`No group` },
        ],
        (id) => {
          draft.group = allGroups().find((group) => group.id === id) ?? null;
        },
        draft.group?.id ?? "",
        {
          create: {
            label: (name) => t`New group "${{ name }}"`,
            run: (name) => (draft.group = groupNamed(name)),
          },
        },
      );
      return;
    }
    const chosen = targets();
    if (chosen.length === 0) {
      notice(t`No thread here.`);
      return;
    }
    if (!chosen.every((thread) => groupsEnabled(thread.environmentId))) {
      notice(t`Thread groups are off on this machine. Turn them on in Settings.`);
      return;
    }
    const shared = chosen[0]!.group;
    const one = shared && chosen.every((thread) => thread.group?.id === shared.id) ? shared : null;
    const count = chosen.length;
    const items: PickerItem[] = [
      ...allGroups()
        .filter((group) => chosen.some((thread) => thread.group?.id !== group.id))
        .map((group) => ({ value: `join:${group.id}`, label: t`Move to ${{ name: group.name }}` })),
      ...(chosen.some((thread) => thread.group)
        ? [{ value: "remove", label: t`Remove from group` }]
        : []),
      ...(one
        ? [
            { value: "rename", label: t`Rename "${{ name: one.name }}"…` },
            { value: "ungroup", label: t`Ungroup "${{ name: one.name }}"` },
            { value: "new", label: t`New thread in "${{ name: one.name }}"` },
          ]
        : []),
    ];
    ui.picker = openPicker(
      count === 1
        ? t`Group "${{ title: truncate(chosen[0]!.title, 30) }}" · type a name for a new group`
        : t`Group ${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })} · type a name for a new group`,
      items,
      (value) => {
        if (value.startsWith("join:")) {
          const group = allGroups().find((candidate) => `join:${candidate.id}` === value);
          if (group) void setGroups(chosen, group);
        } else if (value === "remove") void setGroups(chosen, null);
        else if (value === "ungroup" && one) {
          // Every member, including threads a collapsed section hides.
          void setGroups(
            threads.filter((thread) => thread.group?.id === one.id),
            null,
          );
        } else if (value === "new" && one) {
          const at = chosen[0]!;
          beginDraft();
          ui.draft = {
            ...ui.draft!,
            environmentId: at.environmentId,
            projectId: at.projectId,
            group: one,
          };
        } else if (value === "rename" && one) {
          ui.picker = openPicker(t`Rename "${{ name: one.name }}"`, [], () => {}, undefined, {
            filter: one.name,
            create: {
              label: (name) => t`Rename to "${{ text: name }}"`,
              run: (name) =>
                void setGroups(
                  threads.filter((thread) => thread.group?.id === one.id),
                  { id: one.id, name },
                ),
            },
          });
        }
      },
      undefined,
      {
        create: {
          label: (name) => {
            const existing = allGroups().find(
              (group) => group.name.toLowerCase() === name.toLowerCase(),
            );
            return existing ? t`Move to ${{ name: existing.name }}` : t`New group "${{ name }}"`;
          },
          run: (name) => void setGroups(chosen, groupNamed(name)),
        },
      },
    );
  }

  /** After the open thread settles or snoozes, the next one in list order that stays, else a draft. */
  function advanceFrom(moved: ReadonlyArray<EnvironmentThreadShell>) {
    const current = openThread();
    if (!current || !moved.some((thread) => keyOf(thread) === keyOf(current))) return;
    const movedKeys = new Set(moved.map(keyOf));
    const at = order.findIndex((thread) => keyOf(thread) === keyOf(current));
    const stays = (thread: EnvironmentThreadShell) =>
      !movedKeys.has(keyOf(thread)) &&
      thread.settledOverride !== "settled" &&
      thread.snoozedUntil === null;
    // From the sidebar, a fresh draft would pull focus into its composer mid-triage.
    const next =
      order.slice(at + 1).find(stays) ??
      (isFocused("sidebar") ? order.slice(0, at).findLast(stays) : undefined);
    if (next) show(next);
    else beginDraft();
  }

  /** What a thread action did, as a whole sentence about its threads. */
  function targetsDone(action: TargetAction, chosen: ReadonlyArray<EnvironmentThreadShell>) {
    const count = chosen.length;
    return count === 1
      ? t`${select({ action }, { settled: "Settled", archived: "Archived", snoozed: "Snoozed", woke: "Woke", pinned: "Pinned or unpinned", unread: "Marked unread", other: "" })} "${{ title: truncate(chosen[0]!.title, 30) }}"`
      : t`${select({ action }, { settled: "Settled", archived: "Archived", snoozed: "Snoozed", woke: "Woke", pinned: "Pinned or unpinned", unread: "Marked unread", other: "" })} ${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`;
  }

  async function forEachTarget(
    action: TargetAction,
    act: (thread: EnvironmentThreadShell) => Promise<{ readonly _tag: string }>,
    undo?: (thread: EnvironmentThreadShell) => Promise<unknown>,
    advances = false,
  ) {
    const chosen = targets();
    if (chosen.length === 0) {
      notice(t`No thread here.`);
      return;
    }
    if (advances) advanceFrom(chosen);
    const results = await Promise.all(chosen.map(act));
    const failed = results.filter((result) => result._tag !== "Success").length;
    ui.marked.clear();
    if (failed > 0) {
      notice(
        t`${select({ action }, { settled: "Settled", archived: "Archived", snoozed: "Snoozed", woke: "Woke", pinned: "Pinned or unpinned", unread: "Marked unread", other: "" })} failed for ${{ failed: String(failed) }} of ${{ total: String(chosen.length) }}.`,
      );
      return;
    }
    const done = targetsDone(action, chosen);
    if (undo) {
      ui.undo = {
        label: done,
        at: Date.now(),
        run: () => Promise.all(chosen.map(undo)),
      };
      notice(`${done} · ${t`${{ shortcut: "leader u" }} undoes`}`);
    } else notice(done);
  }

  function command<I extends { readonly threadId: ThreadId }, A, E>(
    run: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: I }, A, E>,
    thread: EnvironmentThreadShell,
    input: Omit<I, "threadId">,
  ) {
    return runAtomCommand(registry, run, {
      environmentId: thread.environmentId,
      input: { ...input, threadId: thread.id } as unknown as I,
    });
  }

  const settle = () =>
    forEachTarget(
      "settled",
      (thread) => command(threadEnvironment.settle, thread, {}),
      (thread) => command(threadEnvironment.unsettle, thread, { reason: "user" }),
      true,
    );

  const archive = () =>
    forEachTarget(
      "archived",
      (thread) => command(threadEnvironment.archive, thread, {}),
      (thread) => command(threadEnvironment.unarchive, thread, {}),
      true,
    );

  function snooze() {
    const chosen = targets();
    const first = chosen[0];
    if (!first) {
      notice(t`No thread here.`);
      return;
    }
    const configured = config(first.environmentId)?.settings.snoozePresets;
    const presets = resolveSnoozePresets(new Date(), configured ? { presets: configured } : {}, m);
    ui.picker = openPicker(
      t`Snooze until`,
      presets.map((preset) => ({
        value: preset.snoozedUntil,
        label: preset.label,
        detail: preset.whenLabel,
      })),
      (snoozedUntil) =>
        void forEachTarget(
          "snoozed",
          (thread) => command(threadEnvironment.snooze, thread, { snoozedUntil }),
          (thread) => command(threadEnvironment.unsnooze, thread, { reason: "user" }),
          true,
        ),
    );
  }

  const wake = () =>
    forEachTarget("woke", (thread) =>
      thread.snoozedUntil !== null
        ? command(threadEnvironment.unsnooze, thread, { reason: "user" })
        : command(threadEnvironment.unsettle, thread, { reason: "user" }),
    );

  const pin = () =>
    forEachTarget(
      "pinned",
      (thread) =>
        thread.pinnedAt === null
          ? command(threadEnvironment.pin, thread, {})
          : command(threadEnvironment.unpin, thread, {}),
      (thread) =>
        thread.pinnedAt === null
          ? command(threadEnvironment.unpin, thread, {})
          : command(threadEnvironment.pin, thread, {}),
    );

  async function undo() {
    const last = ui.undo;
    ui.undo = null;
    if (!last || Date.now() - last.at > UNDO_WINDOW_MS) {
      notice(t`Nothing to undo.`);
      return;
    }
    await last.run();
    notice(t`Undid: ${{ action: last.label }}`);
  }

  /** Requests first, then failures, then finished turns you haven't seen. */
  function nextNeedingYou() {
    const now = new Date().toISOString();
    const rank = (thread: EnvironmentThreadShell) => {
      const { marker } = threadMarker(thread, now);
      return marker === "needs" ? 0 : marker === "failed" ? 1 : marker === "done" ? 2 : 3;
    };
    const current = openThread();
    const candidates = order
      .filter((thread) => rank(thread) < 3 && (!current || keyOf(thread) !== keyOf(current)))
      .sort((a, b) => rank(a) - rank(b));
    const next = candidates[0];
    if (next) show(next);
    else notice(t`Nothing needs you.`);
  }

  function modelPicker() {
    const thread = openThread();
    const draft = ui.open?.kind === "draft" ? ui.draft : null;
    const environmentId = thread?.environmentId ?? draft?.environmentId ?? null;
    const projectId = thread?.projectId ?? draft?.projectId ?? null;
    const serverConfig = config(environmentId);
    const current = thread?.modelSelection ?? (draft ? draftSettings(draft).model : null);
    const options = buildModelOptions(serverConfig, current, projectId);
    const items: PickerItem[] = groupByProvider(options).flatMap((group) =>
      group.models.map((option) => ({
        value: option.key,
        label: option.label,
        group: group.providerLabel,
        ...(option.isDefault ? { detail: t({ context: "the default model" })`default` } : {}),
      })),
    );
    const currentKey = findModelOption(serverConfig, options, current)?.key;
    const pick = (key: string) => options.find((candidate) => candidate.key === key);
    ui.picker = openPicker(
      t`Model`,
      items,
      (key) => {
        const option = pick(key);
        if (option)
          applyModel(option, option.key === currentKey && current ? current : option.selection);
      },
      currentKey,
      {
        tab: {
          hint: t({ context: "hint, opens a model's options" })`options`,
          run: (key) => {
            const option = pick(key);
            if (option) {
              modelOptionsPicker(
                option,
                option.key === currentKey && current ? current : option.selection,
              );
            }
          },
        },
      },
    );
  }

  /** Effort, fast mode and the rest for one model; ←/→ steps a value, Enter applies them all. */
  function modelOptionsPicker(option: ModelOption, start: ModelSelection) {
    let selection = start;
    const descriptors = () => optionDescriptors(option, selection);
    const items = (): PickerItem[] =>
      descriptors().map((descriptor) => ({
        value: descriptor.id,
        label: descriptor.label,
        detail:
          descriptor.type === "boolean"
            ? descriptor.currentValue
              ? t({ context: "a setting's state" })`on`
              : t({ context: "a setting's state" })`off`
            : (descriptor.options.find((choice) => choice.id === descriptor.currentValue)?.label ??
              t({ context: "a setting's value" })`default`),
      }));
    if (descriptors().length === 0) {
      notice(t`${{ model: option.shortName }} has no options.`);
      return;
    }
    const picker = openPicker(
      t`${{ model: option.shortName }} options`,

      items(),
      () => applyModel(option, selection),
      undefined,
      {
        cycle: (id, step) => {
          const descriptor = descriptors().find((candidate) => candidate.id === id);
          if (!descriptor) return;
          if (descriptor.type === "boolean") {
            selection = withOption(selection, id, !descriptor.currentValue);
          } else {
            const choices = descriptor.options;
            const at = choices.findIndex((choice) => choice.id === descriptor.currentValue);
            const next = choices[(at + step + choices.length) % choices.length];
            if (next) selection = withOption(selection, id, next.id);
          }
          picker.items = items();
        },
      },
    );
    ui.picker = picker;
  }

  function applyModel(option: ModelOption, selection: ModelSelection) {
    const thread = openThread();
    const draft = ui.open?.kind === "draft" ? ui.draft : null;
    if (draft) {
      draft.modelSelection = selection;
      return;
    }
    if (!thread) return;
    const running = registry.get(feedAtom(refOf(thread))).running;
    if (selection.instanceId === thread.modelSelection.instanceId) {
      void setModel(thread, selection);
      return;
    }
    ui.picker = openPicker(
      t`Switch "${{ title: truncate(thread.title, 30) }}" to ${{ provider: option.providerLabel }}?`,
      [
        { value: "yes", label: running ? t`Switch when this run ends` : t`Switch provider` },
        { value: "no", label: t`Keep the current provider` },
      ],
      (answer) => {
        if (answer !== "yes") return;
        if (running) {
          ui.heldSwitches.set(keyOf(thread), selection);
          notice(t`Switches to ${{ model: option.label }} when this run ends.`);
        } else void setModel(thread, selection);
      },
    );
  }

  async function setModel(thread: EnvironmentThreadShell, modelSelection: ModelSelection) {
    const result = await command(threadEnvironment.setModelSelection, thread, { modelSelection });
    notice(result._tag === "Success" ? "" : t`Changing the model failed.`);
  }

  function runModePicker() {
    const thread = openThread();
    const draft = ui.open?.kind === "draft" ? ui.draft : null;
    const environmentId = thread?.environmentId ?? draft?.environmentId ?? null;
    const serverConfig = config(environmentId);
    const projectId = thread?.projectId ?? draft?.projectId ?? null;
    const selection = thread?.modelSelection ?? (draft ? draftSettings(draft).model : null);
    const option = findModelOption(
      serverConfig,
      buildModelOptions(serverConfig, selection, projectId),
      selection,
    );
    const current = thread?.runtimeMode ?? (draft ? draftSettings(draft).runtimeMode : undefined);
    const items = RUNTIME_MODES.flatMap(({ mode, label }): PickerItem[] => {
      if (option?.supportedRuntimeModes && !option.supportedRuntimeModes.includes(mode)) return [];
      const denial = managedRuntimeModeDenial(serverConfig?.managedPolicy, mode, m);
      return [{ value: mode, label: m(label), ...(denial ? { unavailable: denial } : {}) }];
    });
    ui.picker = openPicker(
      t`Run mode`,
      items,
      (value) => {
        const runtimeMode = value as RuntimeMode;
        if (draft) {
          draft.runtimeMode = runtimeMode;
          return;
        }
        if (thread) {
          void command(threadEnvironment.setRuntimeMode, thread, { runtimeMode }).then((result) =>
            notice(result._tag === "Success" ? "" : t`Changing the run mode failed.`),
          );
        }
      },
      current,
    );
  }

  function togglePlan() {
    const draft = ui.open?.kind === "draft" ? ui.draft : null;
    if (draft) {
      draft.interactionMode = draft.interactionMode === "plan" ? "default" : "plan";
      redraw();
      return;
    }
    const thread = openThread();
    if (!thread) return;
    const interactionMode = thread.interactionMode === "plan" ? "default" : "plan";
    void command(threadEnvironment.setInteractionMode, thread, { interactionMode }).then((result) =>
      notice(result._tag === "Success" ? "" : t`Changing plan mode failed.`),
    );
  }

  function projectPicker() {
    const draft = openDraft();
    if (!draft) return;
    const projects = registry.get(environmentProjects.projectsAtom);
    ui.picker = openPicker(
      t`Project`,
      projects.map((candidate) => ({
        value: JSON.stringify([candidate.environmentId, candidate.id]),
        label: candidate.title,
        detail: candidate.workspaceRoot,
      })),
      (value) => {
        const [environmentId, projectId] = JSON.parse(value) as [EnvironmentId, ProjectId];
        draft.environmentId = environmentId;
        draft.projectId = projectId;
        draft.modelSelection = null;
        draft.runtimeMode = null;
        // Both belonged to the old project.
        draft.baseBranch = null;
        draft.pullRequest = null;
      },
      draft.projectId ? JSON.stringify([draft.environmentId, draft.projectId]) : undefined,
    );
  }

  function openDraft() {
    if (ui.open?.kind === "draft" && ui.draft !== null) return ui.draft;
    notice(t`Draft settings apply to a new thread: ${{ shortcut: "leader c" }} starts one.`);
    return null;
  }

  /** Calls back once a query answers, holding it open until then. */
  function whenLoaded<A, E>(
    atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
    done: (value: A | null) => void,
  ) {
    let release: (() => void) | null = null;
    let settled = false;
    const check = () => {
      if (settled) return;
      const result = registry.get(atom);
      if (result._tag === "Initial") return;
      settled = true;
      release?.();
      done(result._tag === "Success" ? result.value : null);
      redraw();
    };
    release = registry.subscribe(atom, check);
    check();
    if (settled) release();
  }

  /** Lists "Loading…" in a picker until the query answers, then what it found. */
  function fillWhenLoaded<A, E>(
    picker: Picker,
    atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
    items: (value: A) => ReadonlyArray<PickerItem>,
    failed: string,
  ) {
    picker.items = [{ value: "", label: t`Loading…`, unavailable: t`Loading` }, ...picker.items];
    const kept = picker.items.slice(1);
    let release: (() => void) | null = null;
    const check = () => {
      const result = registry.get(atom);
      if (ui.picker !== picker) release?.();
      else if (result._tag === "Success") {
        picker.items = [...items(result.value), ...kept];
        release?.();
      } else if (result._tag === "Failure") {
        picker.items = [{ value: "", label: failed, unavailable: failed }, ...kept];
        release?.();
      } else return;
      release = null;
      redraw();
    };
    release = registry.subscribe(atom, check);
    check();
  }

  /** Leader o: where a new thread runs, and how it starts. */
  function draftSettingsMenu(selected?: string) {
    const draft = openDraft();
    if (!draft) return;
    const resolved = draftSettings(draft);
    const inWorktree = resolved.workspaceMode === "worktree";
    const worktreeOnly = draft.pullRequest
      ? { unavailable: t`The pull request decides` }
      : inWorktree
        ? {}
        : { unavailable: t`Only for a new worktree` };
    const on = (value: boolean) =>
      value ? t({ context: "a setting's state" })`on` : t({ context: "a setting's state" })`off`;
    const again = (value: string) => draftSettingsMenu(value);
    const items: Array<PickerItem & { readonly run: () => void }> = [
      {
        value: "project",
        label: t`Project`,
        detail: resolved.project?.title ?? t({ context: "no project chosen" })`none`,
        run: projectPicker,
      },
      {
        value: "workspace",
        label: t`Workspace`,
        detail: inWorktree ? t`new worktree` : t`this checkout`,
        ...(draft.pullRequest
          ? { unavailable: t`The pull request decides` }
          : resolved.isRepo === false
            ? { unavailable: t`Not a Git repository` }
            : {}),
        run: () => {
          draft.workspaceMode = inWorktree ? "local" : "worktree";
          again("workspace");
        },
      },
      {
        value: "base",
        label: t`Base branch`,
        detail: resolved.baseBranch ?? t`current branch`,
        ...worktreeOnly,
        run: branchPicker,
      },
      {
        value: "origin",
        label: t`Start from remote`,
        detail: on(resolved.startFromOrigin),
        ...worktreeOnly,
        run: () => {
          draft.startFromOrigin = !resolved.startFromOrigin;
          again("origin");
        },
      },
      draft.pullRequest
        ? {
            value: "pr",
            label: t`Drop the pull request`,
            detail: workspaceLabel(draft, resolved),
            run: () => {
              draft.pullRequest = null;
              again("pr");
            },
          }
        : { value: "pr", label: t`From a pull request…`, run: pullRequestPicker },
      { value: "model", label: t`Model…`, run: modelPicker },
      {
        value: "mode",
        label: t`Run mode…`,
        detail: runtimeModeLabel(resolved.runtimeMode),
        run: runModePicker,
      },
      {
        value: "plan",
        label: t`Plan mode`,
        detail: on(draft.interactionMode === "plan"),
        run: () => {
          togglePlan();
          again("plan");
        },
      },
    ];
    ui.picker = openPicker(
      t`New thread`,
      items,
      (value) => items.find((item) => item.value === value)?.run(),
      selected,
    );
  }

  function branchPicker() {
    const draft = openDraft();
    const target = draft ? project(draft.environmentId, draft.projectId) : null;
    if (!draft || !target) return;
    const resolved = draftSettings(draft);
    const picker = openPicker(
      t`Base branch`,
      [],
      (name) => {
        draft.baseBranch = name;
        draftSettingsMenu("base");
      },
      resolved.baseBranch ?? undefined,
      {
        create: {
          label: (name) => t`Use "${{ name }}"`,
          run: (name) => {
            draft.baseBranch = name;
            draftSettingsMenu("base");
          },
        },
      },
    );
    ui.picker = picker;
    fillWhenLoaded(
      picker,
      vcsEnvironment.listRefs({
        environmentId: target.environmentId,
        input: { cwd: target.workspaceRoot, refKind: "local", limit: 200 },
      }),
      (refs) =>
        refs.refs.map((ref) => ({
          value: ref.name,
          label: ref.name,
          ...(ref.current
            ? { detail: t({ context: "the checked-out branch" })`current` }
            : ref.isDefault
              ? { detail: t({ context: "the default branch" })`default` }
              : ref.worktreePath
                ? { detail: shortPaths(ref.worktreePath) }
                : {}),
        })),
      t`Couldn't read the branches`,
    );
  }

  /** A new thread in its own worktree at a pull request's head; type a number or URL too. */
  function pullRequestPicker() {
    const draft = ui.open?.kind === "draft" ? ui.draft : null;
    const target = draft ? project(draft.environmentId, draft.projectId) : startingProject();
    if (!target) {
      notice(t`Open a project first: a pull request belongs to one.`);
      return;
    }
    const start = (reference: string, metadata: PullRequestContextMetadata | null) => {
      if (!draft || draft.projectId !== target.id) {
        beginDraft(ui.draft);
        ui.draft!.environmentId = target.environmentId;
        ui.draft!.projectId = target.id;
      }
      ui.draft!.pullRequest = { reference, metadata };
      ui.draft!.baseBranch = null;
    };
    const picker = openPicker(
      t`Pull request in ${{ project: target.title }}`,
      [],
      (url) => {
        const entry = entries.get(url);
        if (!entry) return;
        start(entry.url, {
          number: entry.number,
          title: entry.title,
          url: entry.url,
          headBranch: entry.headBranch,
          baseBranch: entry.baseBranch,
          state: entry.state,
          isDraft: entry.isDraft,
        });
      },
      undefined,
      {
        create: {
          label: (typed) => t`Use pull request "${{ reference: typed }}"`,
          run: (typed) => start(typed.replace(/^#/, ""), null),
        },
      },
    );
    const entries = new Map<string, PullRequestListEntry>();
    ui.picker = picker;
    fillWhenLoaded(
      picker,
      pullRequestEnvironment.list({
        environmentId: target.environmentId,
        input: { state: "open", projectId: target.id, limit: 100 },
      }),
      (list) => {
        if (list.entries.length === 0) {
          const error = list.errors[0]?.message;
          if (error !== undefined) {
            return [
              { value: "", label: t`${{ error }}: type a number or URL`, unavailable: error },
            ];
          }
          return [
            {
              value: "",
              label: t`No open pull requests: type a number or URL`,
              unavailable: t`No open pull requests`,
            },
          ];
        }
        return list.entries.map((entry) => {
          entries.set(entry.url, entry);
          return {
            value: entry.url,
            label: `#${entry.number} ${entry.title}`,
            detail: [
              entry.isDraft ? t({ context: "pull request state" })`draft` : null,
              entry.author?.login,
              entry.headBranch,
            ]
              .filter(Boolean)
              .join(" · "),
          };
        });
      },
      t`Couldn't list pull requests: type a number or URL`,
    );
  }

  function palette() {
    const group = t({ context: "palette heading" })`Actions`;
    const actions: Array<PickerItem & { run: () => void }> = [
      { value: "new", label: t`New thread…`, group, run: () => beginDraft() },
      { value: "next", label: t`Next thread that needs you`, group, run: nextNeedingYou },
      { value: "model", label: t`Model…`, group, run: modelPicker },
      { value: "mode", label: t`Run mode…`, group, run: runModePicker },
      { value: "plan", label: t`Toggle plan mode`, group, run: togglePlan },
      {
        value: "settle",
        label: t({ context: "verb, a thread" })`Settle`,
        group,
        run: () => void settle(),
      },
      { value: "snooze", label: t({ context: "verb" })`Snooze…`, group, run: snooze },
      { value: "wake", label: t`Wake or un-settle`, group, run: () => void wake() },
      { value: "pin", label: t`Pin or unpin`, group, run: () => void pin() },
      { value: "group", label: t({ context: "verb" })`Group…`, group, run: groupMenu },
      { value: "thread", label: t`Thread actions…`, group, run: threadMenu },
      { value: "draft", label: t`Draft settings…`, group, run: draftSettingsMenu },
      { value: "changes", label: t`Show or hide changes`, group, run: toggleChanges },
      { value: "attach", label: t`Attach an image…`, group, run: attachPicker },
      { value: "sideChats", label: t`Side chats…`, group, run: sideChatsPicker },
      {
        value: "scm",
        label: t`Commit, push or pull request…`,
        group,
        run: () => {
          const thread = openThread();
          if (thread) sourceControlMenu(thread);
          else notice(t`Open a thread first.`);
        },
      },
      {
        value: "pr",
        label: t`New thread from pull request…`,
        group,
        run: pullRequestPicker,
      },
      { value: "settings", label: t`Settings…`, group, run: settingsPicker },
      { value: "layout", label: t`Layout…`, group, run: layoutPicker },
      ...(ui.closedTiles.size > 0
        ? [
            {
              value: "reopen",
              label: t`Reopen closed tiles`,
              group,
              run: () => ui.closedTiles.clear(),
            },
          ]
        : []),
      { value: "keys", label: t`Edit keybindings`, group, run: editKeybindings },
      { value: "quit", label: t`Quit`, group, run: () => app!.stop() },
    ];
    const threadItems = order.map((thread) => ({
      value: `thread:${keyOf(thread)}`,
      label: thread.title,
      group: t({ context: "palette heading" })`Threads`,
      run: () => show(thread),
    }));
    const all = [...actions, ...threadItems];
    ui.picker = openPicker(t`Command palette`, all, (value) =>
      all.find((item) => item.value === value)?.run(),
    );
  }

  function layoutPicker() {
    ui.picker = openPicker(
      t`Layout`,
      (["default", "focus", "tiles"] as const).map((layout) => ({
        value: layout,
        label: layoutLabel(layout),
      })),
      (value) => {
        settings = { ...settings, layout: value as TuiSettings["layout"] };
        ui.zoomed = false;
        writeSettings(settings);
      },
      settings.layout,
    );
  }

  /** The TUI's own settings, changed in place; picking one toggles or cycles it. */
  function settingsPicker() {
    const on = (value: boolean) =>
      value ? t({ context: "a setting's state" })`on` : t({ context: "a setting's state" })`off`;
    ui.picker = openPicker(
      t`Settings`,
      [
        { value: "layout", label: t`Layout`, detail: layoutLabel(settings.layout) },
        {
          value: "icons",
          label: t`Icons`,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- "Nerd Font" is a product name
          detail: settings.icons === "nerd" ? "Nerd Font" : t`plain characters`,
        },
        {
          value: "mouse",
          label: t`Mouse`,
          detail: `${on(settings.mouse)} · ${t`from the next launch`}`,
        },
        {
          value: "notifications",
          label: t`Desktop notifications`,
          detail: on(settings.notifications),
        },
        { value: "vim", label: t`Vim mode`, detail: on(settings.vim) },
        {
          value: "language",
          label: t`Language`,
          detail:
            settings.language === SYSTEM_LANGUAGE
              ? t`same as the terminal`
              : nativeLanguageName(settings.language),
        },
      ],
      (value) => {
        if (value === "language") return languagePicker();
        if (value === "layout") {
          const layouts = ["default", "focus", "tiles"] as const;
          const next = layouts[(layouts.indexOf(settings.layout) + 1) % layouts.length]!;
          settings = { ...settings, layout: next };
          ui.zoomed = false;
        }
        if (value === "icons")
          settings = { ...settings, icons: settings.icons === "nerd" ? "plain" : "nerd" };
        if (value === "mouse") settings = { ...settings, mouse: !settings.mouse };
        if (value === "notifications")
          settings = { ...settings, notifications: !settings.notifications };
        if (value === "vim") {
          settings = { ...settings, vim: !settings.vim };
          ui.vim = createVim();
        }
        writeSettings(settings);
        settingsPicker();
      },
      undefined,
    );
  }

  function languagePicker() {
    ui.picker = openPicker(
      t`Language`,
      [
        // oxlint-disable-next-line t3code/no-untranslated-copy -- environment variable names
        { value: SYSTEM_LANGUAGE, label: t`Same as the terminal`, detail: "LANG, LC_ALL" },
        ...SUPPORTED_LOCALES.map((locale) => ({
          value: locale,
          label: nativeLanguageName(locale),
          detail: locale,
        })),
      ],
      (language) => {
        settings = { ...settings, language };
        writeSettings(settings);
        void showLanguage(language);
      },
      settings.language,
    );
  }

  /** `keybindings.json` lives with the server, so it follows you to every client; a remote one is edited in web. */
  function editKeybindings() {
    const thread = openThread();
    const environmentId = thread?.environmentId ?? [...connectedEnvironments][0] ?? null;
    const path = config(environmentId)?.keybindingsConfigPath;
    if (!path) {
      notice(
        t`Connect to a server first: its ${{ file: "keybindings.json" }} holds your bindings.`,
      );
      return;
    }
    if (isLocalEnvironment(environmentId)) {
      options.notifier?.stop();
      const failed = openInEditor(path);
      options.notifier?.start();
      if (failed) {
        app!.frame.copy(path);
        notice(t`${{ failed }} Copied ${{ path }} instead.`);
      } else
        notice(t`Saved keybindings apply right away · TUI rules need ${{ code: '"when": "tui"' }}`);
    } else {
      notice(t`That server is remote: edit its keybindings in web, under Settings → Keybindings.`);
    }
  }

  function sendAndNewDraft() {
    const message = (ui.composer.get(DRAFT_KEY) ?? "").trim();
    if (ui.open?.kind === "draft" && message) void sendDraft(message, true);
    else notice(t`${{ shortcut: "Leader enter" }} sends a new thread and opens a fresh draft.`);
  }

  const commands: Partial<Record<KeybindingCommand, () => void>> = {
    "commandPalette.toggle": palette,
    "thread.stop": () => void interrupt(),
    "tui.requests.focus": () => {
      if (pending.length > 0) app!.focus(CARD_ID);
      else notice(t`Nothing is waiting on this thread.`);
    },
    "chat.new": () => beginDraft(ui.draft),
    "composer.sendAndNewThread": sendAndNewDraft,
    "modelPicker.toggle": modelPicker,
    "tui.runMode": runModePicker,
    "tui.plan": togglePlan,
    "tui.group": groupMenu,
    "thread.settle": () => void settle(),
    "tui.snooze": snooze,
    "tui.wake": () => void wake(),
    "thread.pin": () => void pin(),
    "tui.nextNeedsYou": nextNeedingYou,
    "thread.undo": () => void undo(),
    "tui.draftSettings": draftSettingsMenu,
    "tui.settings": settingsPicker,
    "tui.threadMenu": threadMenu,
    "tui.changes": toggleChanges,
    "tui.attach": attachPicker,
    "tui.sideChats": sideChatsPicker,
    "tui.focus.left": () => focusToward("left"),
    "tui.focus.down": () => focusToward("down"),
    "tui.focus.up": () => focusToward("up"),
    "tui.focus.right": () => focusToward("right"),
    "thread.regenerateTitle": () => {
      const thread = targets()[0];
      if (thread) void regenerateTitle(thread);
    },
    ...Object.fromEntries(
      ENTRY_COMMANDS.map((command) => [command, () => entryCommand(command)] as const),
    ),
    "tui.thread.archive": () => void archive(),
    "tui.thread.moveUp": () => void moveThread(-1),
    "tui.thread.moveDown": () => void moveThread(1),
    "tui.tile.left": () => moveTile(-1, 0),
    "tui.tile.right": () => moveTile(1, 0),
    "tui.tile.up": () => moveTile(0, -1),
    "tui.tile.down": () => moveTile(0, 1),
    "tui.tile.zoom": () => {
      ui.zoomed = !ui.zoomed;
      // The panel lives in the zoomed tile.
      if (!ui.zoomed && ui.changesOpen) closeChanges();
    },
    "tui.tile.close": closeTile,
  };

  function runCommand(command: KeybindingCommand) {
    const run = commands[command];
    if (run) run();
    else notice(t`${{ command }} isn't in the terminal app.`);
  }

  /** The bindings for the environment in view; rebuilt only when its `keybindings.json` changes. */
  let keymapFor: { source: unknown; keymap: ReturnType<typeof createKeymap> } | null = null;
  function keymap() {
    const thread = openThread();
    const environmentId =
      thread?.environmentId ?? ui.draft?.environmentId ?? [...connectedEnvironments][0] ?? null;
    const source = config(environmentId)?.keybindings ?? null;
    if (keymapFor?.source !== source) keymapFor = { source, keymap: createKeymap(source) };
    return keymapFor.keymap;
  }

  const inComposer = () => isFocused("composer") || isFocused(SIDE_COMPOSER_ID);
  const vimNormal = () => settings.vim && inComposer() && ui.vim.mode === "normal";

  function keyContext(): KeyContext {
    return {
      // Any text field: space types there instead of starting the leader. Vim's normal mode never types.
      composerFocus: (inComposer() && !vimNormal()) || isFocused(OTHER_ID),
      transcriptFocus: isFocused("transcript") || isFocused(SIDE_ID),
      sidebarFocus: isFocused("sidebar"),
      vimNormal: vimNormal(),
      vimInsert: settings.vim && inComposer() && ui.vim.mode === "insert",
      tiles: settings.layout === "tiles",
      vim: settings.vim,
    };
  }

  /** Vim in the composer, ahead of the app's own keys so Esc and normal-mode letters are its. */
  function vimKeys(key: Key): boolean {
    if (!settings.vim || !inComposer() || !composerEditor) return false;
    if (ui.vim.mode === "insert") {
      if (matchesShortcut(key, "escape")) {
        ui.vim.mode = "normal";
        return true;
      }
      if (!splitsEscape(ui.vim, key)) return false;
      ui.vim.mode = "normal";
      key = { ...key, alt: false };
    }
    if (matchesShortcut(key, "escape")) {
      ui.vim.pending = null;
      return false;
    }
    return normalKey(ui.vim, key, composerEditor);
  }

  function applyKeyOutcome(outcome: KeyOutcome, pressed: number, key: Key): boolean {
    switch (outcome.kind) {
      case "run":
        runCommand(outcome.command);
        return true;
      case "armed":
        ui.sequence = { candidates: outcome.candidates, pressed };
        return true;
      case "cancelled":
        notice(t`${{ shortcut: `Leader ${key.base}` }} does nothing.`);
        return true;
      case "none":
        return false;
    }
  }

  /** Every key reaches this first, before the focused text field: app shortcuts win. */
  function keysFirst(key: Key): boolean {
    const handled = route(key);
    if (handled) redraw();
    return handled;
  }

  function route(key: Key): boolean {
    const sequence = ui.sequence;
    if (sequence) {
      ui.sequence = null;
      if (matchesShortcut(key, "escape")) return true;
      return applyKeyOutcome(
        keymap().continue(key, sequence.candidates, sequence.pressed),
        sequence.pressed + 1,
        key,
      );
    }
    if (matchesShortcut(key, "ctrl+c")) {
      app!.stop();
      return true;
    }
    if (ui.pager) {
      pagerKeys(ui.pager, key, {
        close: () => {
          ui.pager = null;
        },
        copy: (copied) => {
          app!.frame.copy(copied);
          notice(t`Copied.`);
        },
      });
      return true;
    }
    if (composerMenuKeys(key)) return true;
    if (vimKeys(key)) return true;
    if (layoutKeys(key)) return true;
    if (applyKeyOutcome(keymap().press(key, keyContext()), 1, key)) return true;
    if (isFocused(OTHER_ID)) {
      if (matchesShortcut(key, "escape")) {
        app!.focus(CARD_ID);
        return true;
      }
      return false;
    }
    if (isFocused(SIDE_COMPOSER_ID) && matchesShortcut(key, "escape")) {
      app!.focus(SIDE_ID);
      return true;
    }
    if (isFocused("composer")) {
      if (matchesShortcut(key, "escape")) {
        app!.focus(ui.open?.kind === "thread" ? "transcript" : "sidebar");
        return true;
      }
      if (matchesShortcut(key, "shift+tab") && pending.length > 0) {
        app!.focus(CARD_ID);
        return true;
      }
      return false;
    }
    return false;
  }

  /**
   * Moves the highlighted thread one place in Pinned or Active with the shared move planner, as
   * mobile's Move up and Move down do. At a group's edge it leaves the group; reaching a group
   * from outside, it joins it at the near end.
   */
  async function moveThread(direction: -1 | 1) {
    const row = sidebarRows.find((each) => each.key === ui.sidebarKey);
    if (row?.kind !== "thread" || (row.section !== "pinned" && row.section !== "active")) {
      notice(t`${{ shortcut: "Alt+↑/↓" }} moves threads in Pinned and Active.`);
      return;
    }
    const section = row.section;
    const moved = row.shell;
    const id = (thread: EnvironmentThreadShell) => `${thread.environmentId}:${thread.id}`;
    // The section as listed: each group's members together, at the group's place.
    const ordered: EnvironmentThreadShell[] = [];
    for (const each of sidebarRows) {
      if (each.kind === "group" && each.key.startsWith(`group:${section}:`))
        ordered.push(...each.threads);
      else if (
        each.kind === "thread" &&
        each.section === section &&
        each.depth === 0 &&
        each.shell.group == null
      )
        ordered.push(each.shell);
    }
    const at = ordered.indexOf(moved);
    const neighbor = ordered[at + direction];
    const group = moved.group ?? null;
    const sameGroup = (thread: EnvironmentThreadShell | undefined) =>
      thread?.group != null && thread.group.id === group?.id;
    // A group change first; then where in the list, planned as if it had already happened.
    let joins: ThreadGroup | null | undefined;
    let destination: ThreadMoveDestination = direction < 0 ? "up" : "down";
    let planned = ordered;
    if (group && !sameGroup(neighbor)) {
      joins = null;
      const members = ordered.filter((thread) => thread !== moved && sameGroup(thread));
      const first = members[0];
      const last = members[members.length - 1];
      if (first && last) {
        // Out of the group, its own key may sort it on either side: plan from the far side.
        const rest = ordered.filter((thread) => thread !== moved);
        const far = direction < 0 ? rest.indexOf(last) + 1 : rest.indexOf(first);
        planned = [...rest.slice(0, far), moved, ...rest.slice(far)];
        const edge = direction < 0 ? first : last;
        destination = { targetId: id(edge), placement: direction < 0 ? "before" : "after" };
      }
    } else if (!group && neighbor?.group) {
      joins = neighbor.group;
      destination = { targetId: id(neighbor), placement: direction < 0 ? "after" : "before" };
    } else if (!neighbor) return;
    const after = (thread: EnvironmentThreadShell) =>
      thread === moved && joins !== undefined ? { ...thread, group: joins ?? undefined } : thread;
    const assignments = createThreadMovePlanner({
      ordered: planned.map(after),
      allThreads: threads.map(after),
      section,
      reorderableEnvironmentIds: connectedEnvironments,
    })(id(moved), destination);
    if (joins !== undefined) {
      const changed = await command(threadEnvironment.setGroup, moved, {
        group: joins,
        expectedGroup: group,
      });
      if (changed._tag !== "Success") {
        notice(t`Moving the thread failed.`);
        return;
      }
    } else if (assignments === null) {
      notice(t`There's no room to move it there.`);
      return;
    }
    const byId = new Map(threads.map((thread) => [id(thread), thread]));
    for (const { id: target, orderKey } of assignments ?? []) {
      const thread = byId.get(target);
      if (!thread) continue;
      const result =
        section === "pinned"
          ? await command(threadEnvironment.reorderPin, thread, { orderKey })
          : await command(threadEnvironment.reorderActive, thread, { orderKey });
      if (result._tag !== "Success") {
        notice(t`Moving the thread failed.`);
        return;
      }
    }
  }

  function sidebarKeys(key: Key): boolean {
    const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : "";
    const at = Math.max(
      0,
      sidebarRows.findIndex((row) => row.key === ui.sidebarKey),
    );
    const moveTo = (index: number) => {
      const row = sidebarRows[Math.max(0, Math.min(sidebarRows.length - 1, index))];
      if (!row) return;
      ui.sidebarKey = row.key;
      if (row.kind === "thread") show(row.shell);
      if (row.kind === "queued") ui.open = { kind: "queued", threadId: row.item.threadId };
    };
    if (matchesShortcut(key, "down") || ch === "j") moveTo(at + 1);
    else if (matchesShortcut(key, "up") || ch === "k") moveTo(at - 1);
    else if (ch === "g") moveTo(0);
    else if (ch === "G") moveTo(sidebarRows.length - 1);
    else if (matchesShortcut(key, "enter") || matchesShortcut(key, "right") || ch === "l") {
      const row = sidebarRows[at];
      if (!row) return false;
      if (row.kind === "thread") app!.focus(parentOf(row.shell) ? SIDE_ID : "composer");
      else if (row.kind === "queued") app!.focus("transcript");
      else if (ui.collapsed.has(row.key)) ui.collapsed.delete(row.key);
      else ui.collapsed.add(row.key);
    } else if (ch === "x") {
      const row = sidebarRows[at];
      if (row?.kind !== "thread") return false;
      if (ui.marked.has(row.key)) ui.marked.delete(row.key);
      else ui.marked.add(row.key);
      moveTo(at + 1);
    } else if (matchesShortcut(key, "escape")) {
      if (ui.marked.size > 0) ui.marked.clear();
      else app!.focus("composer");
    } else if (ch === "i" || matchesShortcut(key, "tab")) app!.focus("composer");
    else return false;
    redraw();
    return true;
  }

  /** The focus keys a transcript keeps; its entry cursor is in the keymap, as `tui.entry.*`. */
  function transcriptKeys(key: Key, thread: EnvironmentThreadShell): boolean {
    const isSide = ui.side !== null && keyOf(thread) === threadKey(ui.side);
    const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : "";
    if (isSide) {
      if (ch === "q") {
        ui.side = null;
        ui.rightTab = "changes";
        app!.focus("transcript");
      } else if ((ch === "[" || ch === "]") && ui.changesOpen) {
        ui.rightTab = "changes";
        focus(CHANGES_ID);
      } else if (ch === "h" || matchesShortcut(key, "left") || matchesShortcut(key, "escape")) {
        app!.focus("transcript");
      } else if (ch === "i" && thread.lineage.sideChat) {
        app!.focus(SIDE_COMPOSER_ID);
      } else return false;
    } else if (ch === "i" || matchesShortcut(key, "escape") || matchesShortcut(key, "tab")) {
      app!.focus("composer");
    } else if (ch === "l" && sideThread()) app!.focus(SIDE_ID);
    else if (ch === "h" || matchesShortcut(key, "left")) app!.focus("sidebar");
    else return false;
    redraw();
    return true;
  }

  const shownEntries = (feed: FeedView) =>
    feed.present?.(ui.expandedRuns, ui.expandedGroups) ?? feed.entries;

  /** Each transcript drawn last frame, by its pane id: what the entry commands act on. */
  const transcripts = new Map<
    string,
    { thread: EnvironmentThreadShell; count: number; view: TranscriptView }
  >();

  function entryCommand(command: KeybindingCommand) {
    const pane = isFocused(SIDE_ID) ? transcripts.get(SIDE_ID) : transcripts.get("transcript");
    if (!pane) return;
    const { thread, count, view } = pane;
    const feedKey = keyOf(thread);
    const cursor = ui.feedCursor.get(feedKey) ?? count - 1;
    // Scrolled by lines, nothing shows as selected: the first J/K picks the entry at the top.
    const scrolled = ui.freeScroll.has(feedKey);
    const move = (to: number) => {
      ui.freeScroll.delete(feedKey);
      ui.pinned.delete(feedKey);
      ui.feedCursor.set(feedKey, Math.max(0, Math.min(count - 1, to)));
    };
    const entry = shownEntries(registry.get(feedAtom(refOf(thread))))[cursor];
    switch (command) {
      case "tui.entry.next":
        return move(scrolled ? cursor : cursor + 1);
      case "tui.entry.previous":
        return move(scrolled ? cursor : cursor - 1);
      case "tui.entry.first":
        return move(0);
      case "tui.entry.last":
        return move(count - 1);
      case "tui.transcript.halfPageDown":
        return scrollTranscript(feedKey, view, view.rows >> 1);
      case "tui.transcript.halfPageUp":
        return scrollTranscript(feedKey, view, -(view.rows >> 1));
      case "tui.transcript.pageDown":
        return scrollTranscript(feedKey, view, view.rows - 1);
      case "tui.transcript.pageUp":
        return scrollTranscript(feedKey, view, -(view.rows - 1));
      case "tui.transcript.lineDown":
        return scrollTranscript(feedKey, view, 1);
      case "tui.transcript.lineUp":
        return scrollTranscript(feedKey, view, -1);
      case "tui.entry.toggle":
        if (entry?.type === "run-fold") {
          if (!entry.workingSince) ui.expandedRuns = toggled(ui.expandedRuns, entry.runId);
        } else if (entry?.type === "work-toggle") {
          ui.expandedGroups = toggled(ui.expandedGroups, entry.groupId);
        } else if (entry && entryToggles(entry)) {
          if (ui.expanded.has(entry.id)) ui.expanded.delete(entry.id);
          else ui.expanded.add(entry.id);
        }
        return;
      case "tui.entry.open":
        if (entry && entryOpensInApp(entry)) return void openInApp(thread);
        if (!entry || !entryPages(entry)) return;
        ui.pager = openPager(pagerTitle(entry), entryCopyText(entry), (frame, columns) =>
          entryPagerLines(frame, entry, columns),
        );
        return;
      case "tui.entry.copy": {
        const copied = entry ? entryCopyText(entry) : "";
        if (copied) {
          app!.frame.copy(copied);
          notice(t`Copied.`);
        }
        return;
      }
      case "tui.entry.copyCode":
        return copyCode(entry);
    }
  }

  /**
   * The thread in the desktop app, which draws what the terminal can't. Over SSH, or where no
   * desktop app takes the link, the hosted app's link is copied instead.
   */
  async function openInApp(thread: EnvironmentThreadShell) {
    const path = `threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.id)}`;
    if (isLocalEnvironment(thread.environmentId) && (await openLink(`t3code://${path}`))) {
      notice(t`Opened the thread in ${{ product: "T3 Code" }}.`);
    } else {
      const url = `${DEFAULT_HOSTED_APP_URL}/${path}`;
      app!.frame.copy(url);
      notice(t`Copied ${{ text: url }}`);
    }
    redraw();
  }

  function copyCode(entry: ThreadFeedEntry | undefined) {
    const blocks = entry ? codeBlocks(entry) : [];
    const copy = (code: string) => {
      app!.frame.copy(code);
      notice(t`Copied the code block.`);
    };
    if (blocks.length === 0) notice(t`No code blocks in this entry.`);
    else if (blocks.length === 1) copy(blocks[0]!.code);
    else
      ui.picker = openPicker(
        t`Copy a code block`,
        blocks.map((block, index) => {
          const lines = block.code.split("\n");
          const count = lines.length;
          return {
            value: String(index),
            label: lines.find((line) => line.trim())?.trim() ?? t`(empty)`,
            detail: [
              block.language,
              t`${plural({ count }, { one: part`${{ count }} line`, other: part`${{ count }} lines` })}`,
            ]
              .filter(Boolean)
              .join(" · "),
          };
        }),
        (value) => copy(blocks[Number(value)]!.code),
      );
  }

  function pagerTitle(entry: ThreadFeedEntry) {
    if (entry.type === "message") {
      return entry.message.role === "user" ? t`Your message` : t({ context: "noun" })`Reply`;
    }
    if (entry.type === "activity-group") {
      const count = entry.activities.length;
      return count > 1
        ? t`${plural({ count }, { one: part`${{ count }} step`, other: part`${{ count }} steps` })}`
        : (entry.activities[0]?.summary ?? t`Step`);
    }
    return t({ context: "a transcript entry" })`Entry`;
  }

  /** The first sidebar row shown: the highlighted one stays near the middle. */
  function sidebarTop(rows: number) {
    const at = sidebarRows.findIndex((row) => row.key === ui.sidebarKey);
    return Math.max(0, Math.min(at - Math.floor(rows / 2), sidebarRows.length - rows));
  }

  /** A left click opens a row, as Enter does; a right click opens a thread's menu. */
  function sidebarMouse(key: Key, rect: Rect): boolean {
    const mouse = key.mouse;
    if (mouse?.action !== "press" || (mouse.button !== "left" && mouse.button !== "right"))
      return false;
    const row = sidebarRows[sidebarTop(rect.rows) + mouse.y - rect.y];
    if (!row) return false;
    ui.sidebarKey = row.key;
    ui.marked.clear();
    app!.focus("sidebar");
    if (row.kind === "thread") {
      show(row.shell);
      if (mouse.button === "right") threadMenu();
    } else if (row.kind === "queued") ui.open = { kind: "queued", threadId: row.item.threadId };
    else if (mouse.button === "left") {
      if (ui.collapsed.has(row.key)) ui.collapsed.delete(row.key);
      else ui.collapsed.add(row.key);
    }
    redraw();
    return true;
  }

  function drawSidebar(frame: Frame, rect: Rect) {
    const mouse = (key: Key) => sidebarMouse(key, rect);
    pane(frame, rect, { id: "sidebar", tabIndex: 1, keys: sidebarKeys, mouse }, (focused) => {
      const muted = frame.theme.muted;
      const raised = surface(frame);
      const top = sidebarTop(rect.rows);
      const openKey = ui.open?.kind === "thread" ? threadKey(ui.open.ref) : null;
      const sideKey = ui.side ? threadKey(ui.side) : null;
      const now = Date.now();
      sidebarRows.slice(top, top + rect.rows).forEach((row, index) => {
        const y = rect.y + index;
        const line = { ...rect, y, rows: 1 };
        const inner = { ...line, x: line.x + 2, columns: line.columns - 3 };
        const cursor = focused && row.key === ui.sidebarKey;
        const isOpen = row.kind === "thread" && (row.key === openKey || row.key === sideKey);
        if (cursor) paint(frame, line, frame.theme.selection);
        else if (isOpen && raised) paint(frame, line, raised);
        const on = cursor ? frame.theme.selection : isOpen && raised ? raised : {};
        if (row.kind === "section") {
          drawSpread(
            frame,
            { ...line, x: line.x + 1, columns: line.columns - 2 },
            y,
            `${row.collapsed ? "▸" : "▾"} ${row.label.toUpperCase()}`,
            { ...on, ...muted, bold: true },
            row.collapsed ? String(row.count) : "",
            { ...on, ...muted },
          );
          return;
        }
        if (row.kind === "group") {
          drawSpread(
            frame,
            inner,
            y,
            `${row.collapsed ? "▸" : "▾"} ${row.label}`,
            { ...on, ...frame.theme.info, bold: true },
            String(row.threads.length),
            { ...on, ...muted },
          );
          return;
        }
        if (row.kind === "queued") {
          if (ui.open?.kind === "queued" && ui.open.threadId === row.item.threadId) {
            text(frame, line.x, y, "▌", { ...on, ...frame.theme.primary });
          }
          const failed = row.item.error !== null;
          text(frame, inner.x, y, failed ? "✗" : "◷", {
            ...on,
            ...(failed ? frame.theme.destructive : frame.theme.warning),
          });
          drawSpread(
            frame,
            { ...inner, x: inner.x + 2, columns: inner.columns - 2 },
            y,
            row.item.title,
            on,
            failed
              ? t({ context: "a queued thread's state" })`failed`
              : t({ context: "a queued thread's state" })`waiting`,
            { ...on, ...muted },
          );
          return;
        }
        const indent = row.depth * 2;
        if (ui.marked.has(row.key)) text(frame, line.x, y, "✓", { ...on, ...frame.theme.primary });
        else if (isOpen) text(frame, line.x, y, "▌", { ...on, ...frame.theme.primary });
        const markStyle =
          row.marker === "needs"
            ? frame.theme.warning
            : row.marker === "failed"
              ? frame.theme.destructive
              : row.marker === "done"
                ? frame.theme.success
                : row.marker === "working"
                  ? frame.theme.primary
                  : muted;
        if (row.marker === "working") animating = true;
        text(
          frame,
          inner.x + indent,
          y,
          row.marker === "working" ? spinner(now) : markerGlyph(settings.icons, row.marker),
          { ...on, ...markStyle },
        );
        const titleStyle =
          row.unseen || isOpen
            ? { ...on, bold: true }
            : row.shell.lineage.relationshipToParent === "subagent"
              ? { ...on, ...muted }
              : on;
        drawSpread(
          frame,
          { ...inner, x: inner.x + indent + 2, columns: inner.columns - indent - 2 },
          y,
          row.shell.title,
          titleStyle,
          age(row.shell.latestUserMessageAt ?? row.shell.updatedAt, now),
          { ...on, ...muted },
        );
      });
      if (sidebarRows.length === 0) text(frame, rect.x + 2, rect.y, t`No threads yet.`, muted);
    });
  }

  function drawTranscript(
    frame: Frame,
    rect: Rect,
    thread: EnvironmentThreadShell,
    id = "transcript",
    tabIndex = 2,
  ) {
    const ref = refOf(thread);
    const feedKey = keyOf(thread);
    const feed = atoms.get(feedAtom(ref));
    const entries = shownEntries(feed);
    // The last column is kept for the scroll thumb, so text never reflows when it shows.
    const columns = rect.columns - 3;
    const now = Date.now();
    const waiting = threadMarker(thread, new Date(now).toISOString()).marker === "needs";
    const layout = feeds.layout(
      frame,
      entries,
      columns,
      ui.expanded,
      now,
      feed.running ? { since: feed.workingSince ?? new Date(now).toISOString(), waiting } : null,
      columns >= 24 ? PICTURE_ROWS : 0,
    );
    if (feed.running && !waiting) animating = true;
    const count = entries.length;
    const shift = feed.hasOlder ? 1 : 0;
    const view: TranscriptView = {
      rows: rect.rows,
      lines: layout.lines.length + shift,
      starts: layout.starts.map((start) => start + shift),
    };
    transcripts.set(id, { thread, count, view });
    pane(
      frame,
      rect,
      {
        id,
        tabIndex,
        keys: (key) => transcriptKeys(key, thread),
        wheel: (key) => {
          scrollTranscript(feedKey, view, key.mouse?.action === "scroll-up" ? -3 : 3);
          redraw();
          return true;
        },
      },
      (focused) => {
        const lines = [...layout.lines];
        if (feed.hasOlder)
          lines.unshift([
            { text: t`Loading older…`, style: frame.styles.style(frame.theme.muted) },
          ]);
        if (count === 0) {
          text(
            frame,
            rect.x,
            rect.y,
            feed.status === "live"
              ? t`No messages yet.`
              : connectedEnvironments.has(thread.environmentId)
                ? t`Loading…`
                : t`Not on this device yet. It loads when the server reconnects.`,
            frame.theme.muted,
          );
          return;
        }
        if (focused) ui.transcriptFocus.add(feedKey);
        else if (ui.transcriptFocus.delete(feedKey)) followLatest(feedKey);
        const followsCursor = focused || ui.freeScroll.has(feedKey);
        let offset: number;
        if (!followsCursor) {
          offset = Math.max(0, lines.length - rect.rows);
        } else {
          const cursor = Math.min(ui.feedCursor.get(feedKey) ?? count - 1, count - 1);
          const start = layout.starts[cursor]! + shift;
          const end = layout.ends[cursor]! + shift;
          const bottom = Math.max(0, lines.length - rect.rows);
          const previous = ui.pinned.has(feedKey) ? bottom : (ui.feedOffset.get(feedKey) ?? bottom);
          offset = previous;
          // The newest entry brings the gap under it, as following the bottom shows it.
          const reach = cursor === count - 1 ? lines.length : end;
          if (!ui.freeScroll.has(feedKey)) {
            if (start < offset) offset = start;
            if (reach > offset + rect.rows) offset = Math.min(start, reach - rect.rows);
          }
          offset = Math.max(0, Math.min(offset, Math.max(0, lines.length - rect.rows)));
          if (focused && !ui.freeScroll.has(feedKey)) {
            for (let y = Math.max(start, offset); y < Math.min(end, offset + rect.rows); y++) {
              text(frame, rect.x, rect.y + y - offset, "▌", frame.theme.primary);
            }
          }
          if ((cursor === 0 || offset === 0) && feed.hasOlder) loadOlder(thread);
        }
        ui.feedOffset.set(feedKey, offset);
        drawLines(frame, { ...rect, x: rect.x + 2, columns }, lines, offset);
        drawBands(
          frame,
          { ...rect, x: rect.x + 4, columns: columns - 2 },
          layout.bands,
          offset - shift,
          thread,
        );
        drawScrollState(frame, rect, lines, offset, focused);
      },
    );
  }

  const PICTURE_ROWS = 10;
  const MOST_IMAGE_BYTES = 20 * 1024 * 1024;

  /** Images over the rows the feed held for them, where all of those rows are in view. */
  function drawBands(
    frame: Frame,
    rect: Rect,
    bands: ReadonlyArray<FeedBand>,
    offset: number,
    thread: EnvironmentThreadShell,
  ) {
    // A cell is about twice as tall as it is wide, unless the terminal says otherwise.
    const tall = frame.cellSize ? frame.cellSize.height / frame.cellSize.width : 2;
    const end = rect.x + rect.columns;
    for (const band of bands) {
      const top = band.line - offset;
      if (top < 0 || top + band.rows > rect.rows) continue;
      let x = rect.x;
      for (const item of band.pictures) {
        if (x >= end - 4) break;
        const shown = threadPicture(thread, item);
        if (shown.state === "ready") {
          const { width, height } = shown.image;
          const columns = Math.min(
            end - x,
            Math.max(1, Math.round((band.rows * tall * width) / height)),
          );
          drawPicture(frame, { x, y: rect.y + top, columns, rows: band.rows }, shown.image);
          x += columns + 2;
        } else {
          const label =
            shown.state === "loading" ? t`Loading image…` : t`Couldn't show this image.`;
          text(frame, x, rect.y + top, truncate(label, end - x), frame.theme.muted);
          x += widthOf(label) + 2;
        }
      }
    }
  }

  function threadPicture(thread: EnvironmentThreadShell, item: FeedPicture): Picture {
    if (item.kind === "url") return picture(item.url, () => fetchImage(item.url), redraw);
    const resource: AssetResource | null =
      item.kind === "attachment"
        ? { _tag: "attachment", attachmentId: item.id, disposition: "inline" }
        : (resolveViewedImageAsset(item.path, {
            threadId: thread.id,
            workspaceRoot:
              thread.worktreePath ?? project(thread.environmentId, thread.projectId)?.workspaceRoot,
          })?.resource ?? null);
    if (resource === null) return { state: "failed" };
    return picture(
      `${thread.environmentId}\u0000${JSON.stringify(resource)}`,
      () => fetchAsset(thread.environmentId, resource),
      redraw,
    );
  }

  /** An image's bytes, from the URL its server signs for it. */
  function fetchAsset(environmentId: EnvironmentId, resource: AssetResource) {
    return new Promise<Uint8Array>((resolve, reject) => {
      whenLoaded(assetEnvironment.createUrl({ environmentId, input: { resource } }), (made) => {
        const connection = registry.get(
          environmentSession.preparedConnectionValueAtom(environmentId),
        );
        const url =
          made && connection._tag === "Some"
            ? resolveAssetUrl(connection.value.httpBaseUrl, made.relativeUrl)
            : null;
        if (url === null) return reject(new Error("The server gave no URL for the image."));
        fetchImage(url).then(resolve, reject);
      });
    });
  }

  /** An image's bytes from a URL, refusing what's too big to be one an agent shows. */
  async function fetchImage(url: string) {
    // oxlint-disable-next-line effecttsgo/global-fetch -- the TUI's UI code runs outside Effect.
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`${response.status}`);
    if (Number(response.headers.get("content-length") ?? 0) > MOST_IMAGE_BYTES)
      throw new Error("Too big to draw.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MOST_IMAGE_BYTES) throw new Error("Too big to draw.");
    return bytes;
  }

  /** A thumb at the right edge for where the view is, and what's left below once you scroll up. */
  function drawScrollState(
    frame: Frame,
    rect: Rect,
    lines: ReadonlyArray<Line>,
    offset: number,
    focused: boolean,
  ) {
    const total = lines.length;
    const most = total - rect.rows;
    if (most <= 0 || rect.rows < 3) return;
    const thumb = Math.max(1, Math.round((rect.rows * rect.rows) / total));
    const top = Math.round(((rect.rows - thumb) * offset) / most);
    const x = rect.x + rect.columns - 1;
    for (let row = top; row < top + thumb; row++)
      text(frame, x, rect.y + row, "┃", frame.theme.muted);
    // Blank padding under the last entry isn't more to read.
    let end = total;
    while (end > 0 && lines[end - 1]!.length === 0) end--;
    const below = end - (offset + rect.rows);
    if (below <= 0) return;
    const latest = focused ? keymap().label("tui.entry.last", keyContext()) : null;
    const count = below;
    const more = t`${plural({ count }, { one: part`${{ count }} more`, other: part`${{ count }} more` })}`;
    const label = ` ↓ ${more}${latest ? ` · ${t`${{ shortcut: latest }} latest`}` : ""} `;
    text(frame, x - 1 - widthOf(label), rect.y + rect.rows - 1, label, {
      ...frame.theme.muted,
      inverse: true,
    });
  }

  /** A subagent read-only: its title and status over its transcript, with no composer. */
  function drawSubagent(frame: Frame, rect: Rect, thread: EnvironmentThreadShell) {
    const { marker } = threadMarker(thread, new Date().toISOString());
    const glyph = markerGlyph(settings.icons, marker);
    drawSpread(
      frame,
      rect,
      rect.y,
      truncate(`↳ ${thread.title}`, Math.max(1, rect.columns - 12)),
      frame.theme.heading,
      glyph,
      marker === "needs" ? frame.theme.warning : frame.theme.muted,
    );
    text(frame, rect.x, rect.y + 1, "─".repeat(rect.columns), frame.theme.muted);
    if (thread.lineage.sideChat) {
      const draftKey = keyOf(thread);
      const inputRows = composerRows(draftKey, rect.columns - 6);
      const [, transcript, input] = cut(rect, "rows", [2, -1, inputRows]);
      drawTranscript(frame, transcript, thread, SIDE_ID, 3);
      drawComposer(
        frame,
        input,
        draftKey,
        t`Message the side chat`,
        (message) => void send(thread, message),
        {
          environmentId: thread.environmentId,
          cwd: threadFolder(thread)?.cwd ?? null,
          instanceId: thread.modelSelection?.instanceId ?? null,
          conversation: true,
          sideChats: false,
        },
        SIDE_COMPOSER_ID,
      );
      return;
    }
    const focused = isFocused(SIDE_ID);
    text(
      frame,
      rect.x,
      rect.y + rect.rows - 1,
      truncate(
        focused
          ? [t`read-only`, t`${{ key: "q" }} closes`, t`${{ key: "h" }} back`].join(" · ")
          : [t({ context: "noun" })`subagent`, t`read-only`].join(" · "),
        rect.columns,
      ),
      frame.theme.muted,
    );
    drawTranscript(frame, { ...rect, y: rect.y + 2, rows: rect.rows - 3 }, thread, SIDE_ID, 3);
  }

  /**
   * Scrolls a transcript by lines rather than entries; the cursor follows to the entry at the top.
   * Reaching the end goes back to following new output.
   */
  function followLatest(feedKey: string) {
    ui.feedCursor.delete(feedKey);
    ui.freeScroll.delete(feedKey);
    ui.pinned.delete(feedKey);
    ui.feedOffset.delete(feedKey);
  }

  function scrollTranscript(feedKey: string, view: TranscriptView, by: number) {
    const last = Math.max(0, view.lines - view.rows);
    const offset = Math.max(0, Math.min(last, (ui.feedOffset.get(feedKey) ?? last) + by));
    ui.feedOffset.set(feedKey, offset);
    ui.freeScroll.add(feedKey);
    if (offset === last) ui.pinned.add(feedKey);
    else ui.pinned.delete(feedKey);
    // The first entry that starts on screen; else the one filling it.
    let entry = view.starts.findIndex((start) => start >= offset);
    if (entry < 0 || view.starts[entry]! >= offset + view.rows) {
      entry = Math.max(0, (entry < 0 ? view.starts.length : entry) - 1);
    }
    ui.feedCursor.set(feedKey, entry);
  }

  /** Leader d: the open thread's uncommitted changes, beside it. */
  function toggleChanges() {
    if (ui.changesOpen) return closeChanges();
    if (!openThread()) {
      notice(t`Open a thread to see its changes.`);
      return;
    }
    ui.changesOpen = true;
    ui.rightTab = "changes";
    ui.changesCursor = 0;
    if (settings.layout === "tiles" && !ui.zoomed) {
      ui.zoomed = true;
      ui.changesZoomed = true;
    }
    ui.focusChanges = true;
    if (ui.mainColumns < 100 && !ui.changesZoomed) {
      notice(t`Changes need a wider window; they show once it's wide enough.`);
    }
  }

  function closeChanges() {
    ui.changesOpen = false;
    if (ui.changesZoomed) ui.zoomed = false;
    ui.changesZoomed = false;
    if (isFocused(CHANGES_ID)) focus("transcript");
  }

  /** Where the thread runs: its worktree, else its project's folder. */
  function threadFolder(thread: EnvironmentThreadShell) {
    if (thread.worktreePath) return { cwd: thread.worktreePath, label: t`worktree` };
    const root = project(thread.environmentId, thread.projectId)?.workspaceRoot;
    return root ? { cwd: root, label: t`project folder` } : null;
  }

  function drawRightTabs(frame: Frame, rect: Rect, tab: "changes" | "subagent") {
    let x = rect.x;
    for (const [value, label] of [
      ["changes", t({ context: "tab, a thread's file changes" })`Changes`],
      ["subagent", sideThread()?.lineage.sideChat ? t`Side chat` : t`Subagent`],
    ] as const) {
      const on = value === tab;
      text(
        frame,
        x,
        rect.y,
        ` ${label} `,
        on ? { ...frame.theme.primary, bold: true } : frame.theme.muted,
      );
      x += widthOf(label) + 3;
    }
    text(
      frame,
      x,
      rect.y,
      `[ ] ${t({ context: "hint, switches tabs" })`switch`}`,
      frame.theme.muted,
    );
  }

  function changesStatus(thread: EnvironmentThreadShell) {
    const folder = threadFolder(thread);
    if (!folder) return { folder, status: null, state: "none" as const };
    const result = atoms.get(
      vcsEnvironment.status({
        environmentId: thread.environmentId,
        input: { cwd: folder.cwd, omitWorkingTreeFiles: false },
      }),
    );
    return {
      folder,
      status: AsyncResult.getOrElse(result, () => null),
      state: result._tag === "Failure" ? ("failed" as const) : ("ok" as const),
    };
  }

  /** Reads a diff, then opens it full screen; `pick` takes the part to show. */
  function openDiff<A, E>(
    title: string,
    atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
    pick: (value: A) => string | null | undefined,
  ) {
    notice(t`Reading ${{ title: tail(title, 40) }}…`);
    whenLoaded(atom, (value) => {
      const diff = value === null ? null : pick(value);
      if (!diff) return notice(value === null ? t`Couldn't read the diff.` : t`No changes here.`);
      ui.notice = "";
      ui.pager = openPager(title, diff, (frame, columns) => diffLines(frame, diff, columns));
    });
  }

  type ChangeRow =
    | {
        readonly kind: "file";
        readonly path: string;
        readonly additions: number;
        readonly deletions: number;
        readonly indent: boolean;
        readonly open: () => void;
      }
    | {
        readonly kind: "turn";
        readonly label: string;
        readonly detail: string;
        readonly open: () => void;
        readonly turn: ThreadCheckpointSummary | null;
      };

  const CHANGE_VIEWS = [
    ["uncommitted", msg("Uncommitted")],
    ["branch", msg({ context: "changes view, the branch's changes" })`Branch`],
    ["turns", msg({ context: "changes view, each agent turn's changes" })`Turns`],
  ] as const;

  /** What the panel lists for the view it shows, and the line under its tabs. */
  function changeRows(
    thread: EnvironmentThreadShell,
    folder: { readonly cwd: string } | null,
    status: VcsStatusResult | null,
  ): {
    readonly rows: ReadonlyArray<ChangeRow>;
    readonly summary: string;
    readonly empty: string;
    readonly base?: string;
  } {
    const environmentId = thread.environmentId;
    if (ui.changesView === "turns") {
      const turns = [...atoms.get(threadDetails.checkpointSummariesAtom(refOf(thread)))].reverse();
      const latest = turns[0]?.checkpointTurnCount ?? 0;
      const turnDiff = (from: number, to: number) =>
        orchestrationEnvironment.turnDiff({
          environmentId,
          input: { threadId: thread.id, fromTurnCount: from, toTurnCount: to },
        });
      const rows: ChangeRow[] = [];
      if (turns.length > 1) {
        rows.push({
          kind: "turn",
          label: t`All turns`,
          detail: "",
          turn: null,
          open: () =>
            openDiff(
              t`${{ title: thread.title }} · all turns`,

              orchestrationEnvironment.fullThreadDiff({
                environmentId,
                input: { threadId: thread.id, toTurnCount: latest },
              }),
              (result) => result.diff,
            ),
        });
      }
      for (const turn of turns) {
        const count = turn.checkpointTurnCount;
        const files = turn.filesTotal?.count ?? turn.files.length;
        const added =
          turn.filesTotal?.additions ?? turn.files.reduce((sum, f) => sum + f.additions, 0);
        const removed =
          turn.filesTotal?.deletions ?? turn.files.reduce((sum, f) => sum + f.deletions, 0);
        const expanded = ui.expandedTurn === count;
        rows.push({
          kind: "turn",
          label: `${expanded ? "▾" : "▸"} ${t`Turn ${{ turn: String(count) }}`}`,
          detail:
            files === 0
              ? t`no files`
              : `${t`${plural({ count: files }, { one: part`${{ count: files }} file`, other: part`${{ count: files }} files` })}`}  +${added} −${removed}`,
          turn,
          open: () => (ui.expandedTurn = expanded ? null : count),
        });
        if (!expanded) continue;
        for (const file of turn.files) {
          rows.push({
            kind: "file",
            path: file.path,
            additions: file.additions,
            deletions: file.deletions,
            indent: true,
            open: () =>
              openDiff(
                t`Turn ${{ turn: String(count) }} · ${{ path: file.path }}`,
                turnDiff(count - 1, count),
                (result) => fileSection(result.diff, file.path),
              ),
          });
        }
      }
      return {
        rows,
        summary:
          turns.length === 0
            ? ""
            : t`${plural({ count: turns.length }, { one: part`${{ count: turns.length }} turn`, other: part`${{ count: turns.length }} turns` })}`,
        empty: t`No turns have changed files yet.`,
      };
    }
    if (folder === null || status === null || !status.isRepo) {
      return { rows: [], summary: "", empty: "" };
    }
    if (ui.changesView === "branch") {
      const baseRef = status.pr?.baseRef;
      const input = {
        cwd: folder.cwd,
        sourceKind: "branch-range" as const,
        ...(baseRef ? { baseRef } : {}),
      };
      const result = atoms.get(reviewEnvironment.diffPreview({ environmentId, input }));
      const source = AsyncResult.getOrElse(result, () => null)?.sources.find(
        (candidate) => candidate.kind === "branch-range",
      );
      const files = source?.files ?? [];
      return {
        rows: files.map((file) => ({
          kind: "file" as const,
          path: file.path,
          additions: file.additions,
          deletions: file.deletions,
          indent: false,
          open: () =>
            openDiff(
              file.path,
              reviewEnvironment.diffPreview({
                environmentId,
                input: {
                  ...input,
                  ...(source?.baseRef ? { baseRef: source.baseRef } : {}),
                  ...(source?.mergeBase ? { mergeBase: source.mergeBase } : {}),
                  file: {
                    path: file.path,
                    previousPath: file.previousPath,
                    sourceKind: "branch-range",
                  },
                },
              }),
              (preview) =>
                preview.sources.find((candidate) => candidate.kind === "branch-range")?.diff,
            ),
        })),
        summary: source
          ? t`${plural({ count: files.length }, { one: part`${{ count: files.length }} file`, other: part`${{ count: files.length }} files` })}`
          : "",
        ...(source?.baseRef ? { base: source.baseRef } : {}),
        empty:
          result._tag === "Failure"
            ? t`Couldn't compare with the base branch.`
            : source
              ? t`Nothing on this branch beyond its base.`
              : t`Reading…`,
      };
    }
    const files = status.workingTree.files;
    return {
      rows: files.map((file) => ({
        kind: "file" as const,
        path: file.path,
        additions: file.insertions,
        deletions: file.deletions,
        indent: false,
        open: () =>
          openDiff(
            file.path,
            reviewEnvironment.diffPreview({
              environmentId,
              input: {
                cwd: folder.cwd,
                sourceKind: "working-tree",
                file: { path: file.path, previousPath: null, sourceKind: "working-tree" },
              },
            }),
            (preview) =>
              preview.sources.find((candidate) => candidate.kind === "working-tree")?.diff,
          ),
      })),
      summary: `${t`${plural({ count: files.length }, { one: part`${{ count: files.length }} file`, other: part`${{ count: files.length }} files` })}`}  +${status.workingTree.insertions} −${status.workingTree.deletions}`,
      empty: status.workingTree.filesOmitted
        ? t`Too many files to list.`
        : t`No uncommitted changes.`,
    };
  }

  /** Goes back to before a turn, after asking: with its files, or the conversation only. */
  function confirmRevert(thread: EnvironmentThreadShell, turn: ThreadCheckpointSummary) {
    const count = turn.checkpointTurnCount;
    if (registry.get(feedAtom(refOf(thread))).running) {
      const stop = keymap().label("thread.stop", keyContext());
      notice(
        stop
          ? t`Stop the running turn first: ${{ shortcut: stop }}.`
          : t`Stop the running turn first.`,
      );
      return;
    }
    const latest = registry.get(threadDetails.checkpointSummariesAtom(refOf(thread))).at(-1);
    const last = latest?.checkpointTurnCount ?? count;
    const turnNumber = String(count);
    const revert = async (restoreFiles: boolean) => {
      const result = await runAtomCommand(registry, threadEnvironment.revertCheckpoint, {
        environmentId: thread.environmentId,
        input: { threadId: thread.id, turnCount: count - 1, restoreFiles },
      });
      if (result._tag !== "Success") {
        notice(t`Couldn't revert: that turn's checkpoint isn't available.`);
        return;
      }
      ui.expandedTurn = null;
      // As on web: the reverted turn's message comes back to the message box to edit.
      const prompt = shownEntries(registry.get(feedAtom(refOf(thread)))).find(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "user" &&
          entry.message.runId === turn.runId,
      );
      const draftKey = keyOf(thread);
      if (prompt?.type === "message" && !(ui.composer.get(draftKey) ?? "").trim()) {
        ui.composer.set(draftKey, prompt.message.text);
        notice(t`Reverted to before turn ${{ turn: turnNumber }}. Its message is back in the box.`);
      } else notice(t`Reverted to before turn ${{ turn: turnNumber }}.`);
      redraw();
    };
    const filesSaved = turn.status === "ready";
    ui.picker = openPicker(
      last > count
        ? t`Revert to before turn ${{ turn: turnNumber }}? Turns ${{ turn: turnNumber }}–${{ last: String(last) }} are removed.`
        : t`Revert to before turn ${{ turn: turnNumber }}? Turn ${{ turn: turnNumber }} is removed.`,
      [
        {
          value: "files",
          label: t`Revert the conversation and files`,
          ...(filesSaved ? {} : { unavailable: t`Files weren't saved for this turn` }),
        },
        { value: "conversation", label: t`Revert the conversation only` },
        { value: "cancel", label: t`Cancel` },
      ],
      (value) => {
        if (value === "files") void revert(true);
        else if (value === "conversation") void revert(false);
      },
      "cancel",
    );
  }

  /** Commit, push, pull and pull request actions for the thread's folder, as web's git menu offers them. */
  function sourceControlMenu(thread: EnvironmentThreadShell) {
    const { folder, status } = changesStatus(thread);
    if (!folder) return notice(t`This thread has no folder.`);
    if (!status) return notice(t`Reading the status…`);
    if (!status.isRepo) return notice(t`Not a Git repository.`);
    const target = { environmentId: thread.environmentId, cwd: folder.cwd };
    const busy = registry.get(vcsActionManager.stateAtom(target)).isRunning;
    const hasOrigin = status.hasPrimaryRemote;
    const quick = resolveQuickAction(status, busy, status.isDefaultRef, hasOrigin, m);
    const quickValue =
      quick.kind === "run_action" && quick.action
        ? quick.action
        : quick.kind === "run_pull"
          ? "pull"
          : quick.kind === "open_pr"
            ? "view"
            : null;
    const items: PickerItem[] = [];
    if (quickValue && !quick.disabled) {
      items.push({ value: quickValue, label: quick.label, detail: t`suggested` });
    }
    for (const item of buildMenuItems(status, busy, hasOrigin, m)) {
      const value = item.kind === "open_pr" ? "view" : (item.dialogAction ?? item.id);
      if (value === quickValue) continue;
      const reason = getGitActionDisabledReason(
        {
          item,
          gitStatus: status,
          isBusy: busy,
          hasOriginRemote: hasOrigin,
        },
        m,
      );
      items.push({ value, label: item.label, ...(reason ? { unavailable: reason } : {}) });
    }
    if (status.behindCount > 0 && quickValue !== "pull") {
      items.push({ value: "pull", label: t({ context: "verb, git pull" })`Pull` });
    }
    const title =
      quick.disabled && quick.hint ? `${t`Source control`} · ${quick.hint}` : t`Source control`;
    ui.picker = openPicker(title, items, (value) => {
      if (value === "view") {
        const url = status.pr?.url;
        if (!url) return;
        app!.frame.copy(url);
        notice(t`Copied ${{ text: url }}`);
      } else if (value === "pull") void pullBranch(thread, target);
      else beginGitAction(thread, target, status, value as GitStackedAction);
    });
  }

  /** Asks for what an action still needs (a commit message, consent on the default branch), then runs it. */
  function beginGitAction(
    thread: EnvironmentThreadShell,
    target: { readonly environmentId: EnvironmentId; readonly cwd: string },
    status: VcsStatusResult,
    action: GitStackedAction,
  ) {
    const includesCommit = action.startsWith("commit") && status.hasWorkingTreeChanges;
    const confirm = (commitMessage: string | undefined) => {
      if (!requiresDefaultBranchConfirmation(action, status.isDefaultRef) || action === "commit") {
        return void runGitAction(thread, target, action, commitMessage, false);
      }
      const copy = resolveDefaultBranchActionDialogCopy(
        {
          action,
          branchName: status.refName ?? "",
          includesCommit,
          terminology: changeRequestTerminologyFor(status),
        },
        m,
      );
      ui.picker = openPicker(
        copy.title,
        [
          { value: "continue", label: copy.continueLabel },
          { value: "feature", label: t`Create a feature branch and continue there` },
          { value: "cancel", label: t`Cancel` },
        ],
        (value) => {
          if (value === "cancel") return;
          void runGitAction(thread, target, action, commitMessage, value === "feature");
        },
        "cancel",
      );
    };
    if (!includesCommit) return confirm(undefined);
    ui.picker = openPicker(
      t`Commit message`,
      [{ value: "generate", label: t`Write one for me`, detail: t`from the changes` }],
      () => confirm(undefined),
      undefined,
      { create: { label: (text) => t`Commit as "${{ text }}"`, run: (text) => confirm(text) } },
    );
  }

  async function runGitAction(
    thread: EnvironmentThreadShell,
    target: { readonly environmentId: EnvironmentId; readonly cwd: string },
    action: GitStackedAction,
    commitMessage: string | undefined,
    featureBranch: boolean,
  ) {
    const result = await runAtomCommand(
      registry,
      vcsActionManager.runStackedAction(target),
      {
        actionId: randomHex(8),
        action,
        ...(commitMessage ? { commitMessage } : {}),
        ...(featureBranch ? { featureBranch: true } : {}),
        threadId: thread.id,
      },
      { reportFailure: false },
    );
    if (result._tag !== "Success") {
      const error = vcsActionErrorText(registry.get(vcsActionManager.stateAtom(target)), m);
      vcsActionManager.resetError(registry, target, "run_change_request");
      return notice(error ?? t`The source control action failed.`);
    }
    const { branch, toast } = result.value;
    if (branch.status === "created" && branch.name) {
      await runAtomCommand(registry, threadEnvironment.updateMetadata, {
        environmentId: thread.environmentId,
        input: { threadId: thread.id, branch: branch.name },
      });
    }
    await refreshStatus(target);
    const said = toast.description ? `${toast.title} ${toast.description}` : toast.title;
    if (toast.cta.kind === "open_pr") {
      app!.frame.copy(toast.cta.url);
      notice(`${said} ${t`Link copied.`}`);
    } else notice(said);
  }

  async function pullBranch(
    thread: EnvironmentThreadShell,
    target: { readonly environmentId: EnvironmentId; readonly cwd: string },
  ) {
    const result = await vcsActionManager.track(
      registry,
      target,
      { operation: "pull", label: t`Pulling` },
      () =>
        runAtomCommand(
          registry,
          vcsEnvironment.pull,
          { environmentId: thread.environmentId, input: { cwd: target.cwd } },
          { reportFailure: false },
        ),
    );
    if (result._tag !== "Success") {
      vcsActionManager.resetError(registry, target, "pull");
      return notice(t`Couldn't pull.`);
    }
    await refreshStatus(target);
    notice(
      result.value.status === "skipped_up_to_date"
        ? t`Already up to date.`
        : t`Pulled the latest on ${{ branch: result.value.refName }}.`,
    );
  }

  const refreshStatus = (target: { readonly environmentId: EnvironmentId; readonly cwd: string }) =>
    runAtomCommand(
      registry,
      vcsEnvironment.refreshStatus,
      { environmentId: target.environmentId, input: { cwd: target.cwd, omitResult: true } },
      { reportFailure: false },
    );

  /** The thread's changes: uncommitted, on its branch, or turn by turn. */
  function drawChanges(frame: Frame, rect: Rect, thread: EnvironmentThreadShell) {
    const { folder, status, state } = changesStatus(thread);
    const repo = status?.isRepo ? status : null;
    const { rows, summary, empty, base } = changeRows(thread, folder, repo);
    const action = folder
      ? atoms.get(
          vcsActionManager.stateAtom({ environmentId: thread.environmentId, cwd: folder.cwd }),
        )
      : null;
    const progress = action?.isRunning
      ? (
          vcsActionLabelText(
            {
              currentLabel: action.currentPhaseLabel ?? action.currentLabel,
              hookName: action.hookName,
            },
            m,
          ) ?? t`Working`
        ).replace(/\.*$/, "…")
      : null;
    ui.changesCursor = Math.max(0, Math.min(ui.changesCursor, rows.length - 1));
    const switchView = (step: 1 | -1) => {
      const at = CHANGE_VIEWS.findIndex(([view]) => view === ui.changesView);
      ui.changesView = CHANGE_VIEWS[(at + step + CHANGE_VIEWS.length) % CHANGE_VIEWS.length]![0];
      ui.changesCursor = 0;
    };
    const keys = (key: Key) => {
      const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : "";
      const row = rows[ui.changesCursor];
      if (ch === "j" || matchesShortcut(key, "down")) ui.changesCursor++;
      else if (ch === "k" || matchesShortcut(key, "up")) ui.changesCursor--;
      else if (ch === "g") ui.changesCursor = 0;
      else if (ch === "G") ui.changesCursor = rows.length - 1;
      else if (ch === ">" || ch === "<") switchView(ch === ">" ? 1 : -1);
      else if (matchesShortcut(key, "enter") || ch === "o") row?.open();
      else if (ch === "r" && row?.kind === "turn" && row.turn) confirmRevert(thread, row.turn);
      else if (ch === "c") sourceControlMenu(thread);
      else if (ch === "q") closeChanges();
      else if (ch === "h" || matchesShortcut(key, "left") || matchesShortcut(key, "escape"))
        focus("transcript");
      else if (ch === "i") focus("composer");
      else if ((ch === "[" || ch === "]") && sideThread()) {
        ui.rightTab = "subagent";
        focus(SIDE_ID);
      } else return false;
      redraw();
      return true;
    };
    const listTop = rect.y + 4;
    const listRows = Math.max(0, rect.rows - 4);
    const top = Math.max(0, ui.changesCursor - listRows + 1);
    const mouse = (key: Key) => {
      if (key.mouse?.action !== "press" || key.mouse.button !== "left") return false;
      if (key.mouse.y === rect.y) {
        let x = rect.x;
        for (const [view, name] of CHANGE_VIEWS) {
          const label = m(name);
          if (key.mouse.x >= x && key.mouse.x < x + widthOf(label) + 2) {
            ui.changesView = view;
            ui.changesCursor = 0;
            redraw();
            return true;
          }
          x += widthOf(label) + 3;
        }
        return false;
      }
      const index = top + key.mouse.y - listTop;
      const row = rows[index];
      if (!row) return false;
      ui.changesCursor = index;
      row.open();
      redraw();
      return true;
    };
    pane(frame, rect, { id: CHANGES_ID, tabIndex: 3, keys, mouse }, (focused) => {
      if (ui.focusChanges) {
        ui.focusChanges = false;
        focus(CHANGES_ID);
      }
      let x = rect.x;
      for (const [view, name] of CHANGE_VIEWS) {
        const label = m(name);
        const on = view === ui.changesView;
        text(
          frame,
          x,
          rect.y,
          ` ${label} `,
          on ? { ...frame.theme.primary, bold: true } : frame.theme.muted,
        );
        x += widthOf(label) + 3;
      }
      const refName = repo?.refName ?? t({ context: "git HEAD state" })`detached`;
      const branch = repo ? (base ? t`${{ branch: refName }} vs ${{ base }}` : refName) : "";
      const remote = repo
        ? [
            repo.aheadCount > 0 ? `↑${repo.aheadCount}` : null,
            repo.behindCount > 0 ? `↓${repo.behindCount}` : null,
            repo.pr ? `PR #${repo.pr.number} ${repo.pr.state}` : null,
          ]
            .filter(Boolean)
            .join("  ")
        : "";
      drawSpread(
        frame,
        rect,
        rect.y + 1,
        branch || folder?.label || "",
        frame.theme.heading,
        remote,
        frame.theme.muted,
      );
      drawSpread(
        frame,
        rect,
        rect.y + 2,
        branch ? (folder?.label ?? "") : "",
        frame.theme.muted,
        progress ?? summary,
        progress ? frame.theme.primary : frame.theme.muted,
      );
      text(frame, rect.x, rect.y + 3, "─".repeat(rect.columns), frame.theme.muted);
      const message =
        ui.changesView === "turns"
          ? rows.length === 0
            ? empty
            : null
          : folder === null
            ? t`This thread has no folder.`
            : state === "failed"
              ? t`Couldn't read the status.`
              : status === null
                ? t`Reading…`
                : !status.isRepo
                  ? t`Not a Git repository.`
                  : rows.length === 0
                    ? empty
                    : null;
      if (message) text(frame, rect.x, listTop, message, frame.theme.muted);
      rows.slice(top, top + listRows).forEach((row, index) => {
        const y = listTop + index;
        const selected = focused && top + index === ui.changesCursor;
        const line = { x: rect.x, y, columns: rect.columns, rows: 1 };
        if (selected) paint(frame, line, frame.theme.selection);
        const base = selected ? frame.theme.selection : {};
        const right = row.kind === "file" ? `+${row.additions} −${row.deletions}` : row.detail;
        const left = row.kind === "file" ? `${row.indent ? "   " : ""}${row.path}` : row.label;
        const room = Math.max(4, rect.columns - widthOf(right) - 3);
        text(
          frame,
          rect.x + 1,
          y,
          row.kind === "file" ? tail(left, room) : truncate(left, room),
          row.kind === "turn" ? { ...base, bold: true } : base,
        );
        text(frame, rect.x + rect.columns - widthOf(right), y, right, {
          ...base,
          ...frame.theme.muted,
        });
      });
    });
  }

  /** The open thread, draft or queued thread, with its subagent beside it when one is open. */
  function drawMain(frame: Frame, mainRect: Rect, ready: boolean) {
    const thread = openThread();
    const queued = ui.open?.kind === "queued" ? queuedItem(ui.open.threadId) : null;
    ui.mainColumns = mainRect.columns;
    if (ui.open?.kind === "draft") drawDraft(frame, mainRect);
    else if (queued) drawQueued(frame, mainRect, queued);
    else if (thread) {
      const side = sideThread();
      // Too narrow for a second column, the changes panel waits; a subagent covers its parent.
      const changes = ui.changesOpen && mainRect.columns >= 100;
      const tab = side && (ui.rightTab === "subagent" || !changes) ? "subagent" : "changes";
      if (!side && !changes) drawThread(frame, mainRect, thread);
      else if (tab === "changes" || mainRect.columns >= 100) {
        const sideColumns = Math.max(40, Math.floor(mainRect.columns * 0.4));
        const [left, rule, right] = cut(mainRect, "columns", [-1, 2, sideColumns]);
        drawThread(frame, left, thread);
        for (let y = rule.y; y < rule.y + rule.rows; y++)
          text(frame, rule.x + 1, y, "│", frame.theme.muted);
        let pane = { ...right, x: right.x + 1, columns: right.columns - 1 };
        if (side && changes) {
          drawRightTabs(frame, pane, tab);
          pane = { ...pane, y: pane.y + 1, rows: pane.rows - 1 };
        }
        if (tab === "subagent" && side) drawSubagent(frame, pane, side);
        else drawChanges(frame, pane, thread);
      } else if (side) {
        // Too narrow for both: the subagent covers its parent until q closes it.
        drawThread(frame, mainRect, thread);
        paint(frame, mainRect, {});
        drawSubagent(frame, mainRect, side);
      }
    } else if (ui.open?.kind === "thread") {
      pending = [];
      text(frame, mainRect.x, mainRect.y, t`Starting the thread…`, frame.theme.muted);
      pane(frame, { ...mainRect, rows: 0 }, { id: "transcript", tabIndex: -1 }, () => {});
      drawComposer(
        frame,
        { ...mainRect, y: mainRect.y + mainRect.rows - 1, rows: 1 },
        "pending",
        t`Waiting for the thread…`,
        () => {},
      );
    } else {
      pending = [];
      text(
        frame,
        mainRect.x,
        mainRect.y,
        ready ? t`Loading threads…` : t`Connecting…`,
        frame.theme.muted,
      );
    }
  }

  /** The threads that get a tab or a tile: Pinned, Active and Working, in sidebar order. */
  function tabThreads(): EnvironmentThreadShell[] {
    const listed = sidebarRows.flatMap((row) =>
      row.kind === "thread" &&
      row.depth === 0 &&
      (row.section === "pinned" || row.section === "active" || row.section === "working") &&
      !ui.closedTiles.has(row.key)
        ? [row.shell]
        : [],
    );
    const open = openThread();
    return open && !listed.includes(open) ? [...listed, open] : listed;
  }

  /** Focus layout: one row of tabs, the open one raised; Alt+1–9 picks one. */
  function drawTabs(frame: Frame, rect: Rect) {
    const tabs = tabThreads();
    const open = openThread();
    const now = new Date().toISOString();
    const labels = tabs.map((thread, index) => {
      const glyph = markerGlyph(settings.icons, threadMarker(thread, now).marker);
      return ` ${index < 9 ? `${index + 1} ` : ""}${glyph ? `${glyph} ` : ""}${truncate(thread.title, 24)} `;
    });
    // Starts late enough that the open tab shows.
    const at = Math.max(0, open ? tabs.indexOf(open) : 0);
    let first = 0;
    const widthFrom = (from: number, to: number) =>
      labels.slice(from, to + 1).reduce((sum, label) => sum + widthOf(label) + 1, 0);
    while (first < at && widthFrom(first, at) > rect.columns - 4) first++;
    let x = rect.x + 1;
    if (first > 0) x = text(frame, x, rect.y, "‹ ", frame.theme.muted);
    for (let index = first; index < tabs.length; index++) {
      const label = labels[index]!;
      if (x + widthOf(label) > rect.x + rect.columns - 2) {
        text(frame, rect.x + rect.columns - 2, rect.y, "›", frame.theme.muted);
        break;
      }
      const current = tabs[index] === open;
      x = text(frame, x, rect.y, label, current ? frame.theme.selection : frame.theme.muted);
      x += 1;
    }
  }

  /** Tiles layout: up to four threads; the open one is live, the rest show their transcripts. */
  function drawTiles(frame: Frame, rect: Rect, ready: boolean) {
    const tiles = tileThreads();
    if (tiles.length === 0) {
      drawMain(frame, rect, ready);
      return;
    }
    const open = openThread();
    const rects = tileRects(rect, tiles.length);
    tiles.forEach((thread, index) => {
      const current = thread === open;
      const inner = drawPanel(frame, rects[index]!, {
        style: current ? frame.theme.focusBorder : frame.theme.muted,
        title: ` ${index + 1} ${truncate(thread.title, Math.max(4, rects[index]!.columns - 10))} `,
        titleStyle: current ? frame.theme.heading : frame.theme.muted,
      });
      if (current) drawThread(frame, inner, thread, false);
      else drawTranscript(frame, inner, thread, `tile:${index}`, -1);
    });
  }

  /** The first four tabs, with the open thread in place of the last when it's further down. */
  function tileThreads(): EnvironmentThreadShell[] {
    const tabs = tabThreads();
    const tiles = tabs.slice(0, 4);
    const open = openThread();
    if (open && !tiles.includes(open)) tiles[Math.min(3, tiles.length)] = open;
    return tiles;
  }

  function tileRects(rect: Rect, count: number): Rect[] {
    const [top, bottom] = cut(rect, "rows", [Math.ceil(rect.rows / 2), -1]);
    const halves = (row: Rect) => cut(row, "columns", [Math.ceil(row.columns / 2), -1]);
    if (count === 1) return [rect];
    if (count === 2) return [...halves(rect)];
    if (count === 3) return [...halves(top), bottom];
    return [...halves(top), ...halves(bottom)];
  }

  /** Alt+1–9 picks a tab or tile; in Tiles, Alt+arrows or Alt+h/j/k/l move, Alt+z zooms, Alt+x closes. */
  /** Alt+1–9 pick a tab or tile; in Tiles, vim's normal mode takes 1–4 without Alt. */
  function layoutKeys(key: Key): boolean {
    if (settings.layout === "default" || key.ctrl || key.name !== "char") return false;
    const tiles = settings.layout === "tiles" && !ui.zoomed;
    const bare =
      tiles && settings.vim && !key.alt && (isFocused("transcript") || isFocused(SIDE_ID));
    if (!key.alt && !bare) return false;
    const digit = Number.parseInt(key.text, 10);
    if (!(digit >= 1 && digit <= (bare ? 4 : 9))) return false;
    const thread = (tiles ? tileThreads() : tabThreads())[digit - 1];
    if (thread) show(thread);
    return true;
  }

  /**
   * Moves the focus to the pane on that side: the sidebar, transcript, request card, composer
   * and subagent pane as they sit on screen. In Tiles, past the open tile's edge is the next tile.
   */
  function focusToward(direction: "left" | "right" | "up" | "down") {
    const first = (...ids: string[]) => ids.some((id) => app!.focus(id));
    const tiles = settings.layout === "tiles" && !ui.zoomed;
    const tile = (across: -1 | 0 | 1, down: -1 | 0 | 1, land: string) => {
      if (tiles && moveTile(across, down)) focus(land);
    };
    const inCard = isFocused(CARD_ID) || isFocused(OTHER_ID);
    const inMain = isFocused("transcript") || isFocused("composer") || inCard;
    const here = isFocused("transcript") ? "transcript" : "composer";
    switch (direction) {
      case "left":
        if (isFocused(SIDE_ID) || isFocused(CHANGES_ID)) first("transcript");
        else if (inMain && !first("sidebar")) tile(-1, 0, here);
        return;
      case "right":
        if (isFocused("sidebar")) first("composer", "transcript");
        else if (inMain && !first(SIDE_ID, CHANGES_ID)) tile(1, 0, here);
        return;
      case "up":
        if (isFocused("composer")) first(CARD_ID, "transcript");
        else if (inCard) first("transcript");
        else if (isFocused("transcript")) tile(0, -1, "composer");
        return;
      case "down":
        if (isFocused("transcript")) first(CARD_ID, "composer");
        else if (inCard) first("composer");
        else if (isFocused("composer")) tile(0, 1, "transcript");
        return;
    }
  }

  /** The tile beside the open one in the 2×2 grid. */
  /** False when there's no tile that way. */
  function moveTile(across: -1 | 0 | 1, down: -1 | 0 | 1): boolean {
    const open = openThread();
    if (settings.layout !== "tiles" || ui.zoomed || !open) return false;
    const list = tileThreads();
    const at = list.indexOf(open);
    if (at < 0) return false;
    const column = (at % 2) + across;
    if (column < 0 || column > 1) return false;
    const target = list[at + across + down * 2];
    if (target) show(target);
    return target !== undefined;
  }

  function closeTile() {
    const open = openThread();
    if (!open) return;
    ui.closedTiles.add(keyOf(open));
    const next = tabThreads()[0];
    if (next) show(next);
    notice(t`Tile closed · the palette's Reopen closed tiles brings it back.`);
  }

  function loadOlder(thread: EnvironmentThreadShell) {
    const key = keyOf(thread);
    if (ui.loadingOlder.has(key)) return;
    ui.loadingOlder.add(key);
    void runAtomCommand(
      registry,
      threadEnvironment.loadEarlierHistory,
      { environmentId: thread.environmentId, input: { threadId: thread.id } },
      { reportFailure: false },
    ).finally(() => {
      ui.loadingOlder.delete(key);
      redraw();
    });
  }

  /** The message box on screen, and what its `@` and `/` menus search. */
  function openComposer(): {
    readonly draftKey: string;
    readonly scope: ComposerScope | null;
  } | null {
    const thread = openThread();
    if (thread) {
      return {
        draftKey: keyOf(thread),
        scope: {
          environmentId: thread.environmentId,
          cwd: threadFolder(thread)?.cwd ?? null,
          instanceId: thread.modelSelection?.instanceId ?? null,
          conversation: true,
          sideChats: sideChatUnavailable(thread) === null,
        },
      };
    }
    if (ui.open?.kind !== "draft" || !ui.draft) return null;
    const environmentId = ui.draft.environmentId;
    const root = project(environmentId, ui.draft.projectId)?.workspaceRoot ?? null;
    return {
      draftKey: DRAFT_KEY,
      scope: environmentId
        ? { environmentId, cwd: root, instanceId: null, conversation: false, sideChats: false }
        : null,
    };
  }

  function attachImages(draftKey: string, added: ReadonlyArray<LocalImage>) {
    const current = ui.images.get(draftKey) ?? [];
    const next = [
      ...current,
      ...added.filter((image) => !current.some((each) => each.path === image.path)),
    ];
    ui.images.set(draftKey, next);
    notice(t`Attached ${{ names: added.map((image) => image.name).join(", ") }}.`);
  }

  /**
   * Images on this computer: type or paste a path, or pick one in the thread's folder when the
   * server runs here. Attached images are listed first, to remove.
   */
  function attachPicker() {
    const composer = openComposer();
    if (!composer) return notice(t`Open a thread or the new-thread box first.`);
    const { draftKey, scope } = composer;
    const attached = ui.images.get(draftKey) ?? [];
    const items: PickerItem[] = attached.map((image) => ({
      value: `remove:${image.path}`,
      label: t`Remove ${{ name: image.name }}`,
      group: t({ context: "heading, images attached to a message" })`Attached`,
    }));
    const picker = openPicker(
      t`Attach an image: type or paste its path`,
      items,
      (value) => {
        if (value.startsWith("remove:")) {
          const path = value.slice("remove:".length);
          ui.images.set(
            draftKey,
            (ui.images.get(draftKey) ?? []).filter((image) => image.path !== path),
          );
          return;
        }
        const image = localImage(value);
        if (typeof image === "string") notice(image);
        else attachImages(draftKey, [image]);
      },
      undefined,
      {
        create: {
          label: (path) => t`Attach ${{ path: resolvePath(path) }}`,
          run: (path) => {
            const image = localImage(path);
            if (typeof image === "string") notice(image);
            else attachImages(draftKey, [image]);
          },
        },
      },
    );
    ui.picker = picker;
    // The server's folder is this computer's only when the server runs here.
    if (!scope?.cwd || !isLocalEnvironment(scope.environmentId)) return;
    const cwd = scope.cwd;
    whenLoaded(
      projectEnvironment.searchEntries({
        environmentId: scope.environmentId,
        input: { cwd, query: "", limit: 50, kind: "file", imageOnly: true },
      }),
      (found) => {
        const images = (found?.entries ?? [])
          .filter((entry) => isImagePath(entry.path))
          .map((entry) => ({
            value: `${cwd}/${entry.path}`,
            label: entry.path,
            group: t`In this folder`,
          }));
        picker.items = [...picker.items, ...images];
        redraw();
      },
    );
  }

  /** What a composer's `@`, `/` and `$` menus search: the checkout and the provider of the next turn. */
  interface ComposerScope {
    readonly environmentId: EnvironmentId;
    readonly cwd: string | null;
    readonly instanceId: ModelSelection["instanceId"] | null;
    readonly conversation: boolean;
    /** Whether `/btw` and `/side` can fork it into a side chat. */
    readonly sideChats: boolean;
  }

  const triggerKey = (trigger: ComposerTrigger) =>
    `${trigger.kind}:${trigger.rangeStart}:${trigger.query}`;

  /** Files for `@`; built-in, provider and skill commands for `/`; skills for `$`. As web and mobile offer them. */
  function menuItems(trigger: ComposerTrigger, scope: ComposerScope): ReadonlyArray<MenuItem> {
    const query = trigger.query.toLowerCase();
    if (trigger.kind === "path") {
      if (!scope.cwd) return [];
      if (ui.pathWanted !== trigger.query) {
        ui.pathWanted = trigger.query;
        clearTimeout(ui.pathTimer);
        // One search per pause in typing, not per key.
        ui.pathTimer = setTimeout(() => {
          ui.pathQuery = ui.pathWanted;
          redraw();
        }, 200);
      }
      const result = atoms.get(
        projectEnvironment.searchEntries({
          environmentId: scope.environmentId,
          input: {
            cwd: scope.cwd,
            query: ui.pathQuery.slice(0, 256).replace(/[\uD800-\uDBFF]$/, ""),
            limit: 20,
          },
        }),
      );
      const found = AsyncResult.getOrElse(result, () => null);
      if (!found) {
        return [
          {
            label: result._tag === "Failure" ? t`Couldn't search the files.` : t`Searching…`,
            detail: "",
            replacement: null,
          },
        ];
      }
      return found.entries.map((entry) => {
        const slash = entry.path.lastIndexOf("/");
        return {
          label: entry.path.slice(slash + 1) + (entry.kind === "directory" ? "/" : ""),
          detail: slash > 0 ? entry.path.slice(0, slash) : "",
          replacement: `${serializeComposerFileLink(entry.path)} `,
        };
      });
    }
    if (trigger.kind !== "slash-command" && trigger.kind !== "skill") return [];
    const provider = scope.instanceId
      ? atoms
          .get(serverEnvironment.providersValueAtom(scope.environmentId))
          ?.find((each) => each.instanceId === scope.instanceId)
      : undefined;
    const skills = provider
      ? getProviderSkillsForSlashMenu(resolveProviderSkillsForCwd(provider, scope.cwd), true)
      : [];
    const skillQuery = query.replace(/^skill:/, "");
    const skillItems = skills
      .filter((skill) => skill.name.toLowerCase().includes(skillQuery))
      .sort(
        (a, b) =>
          Number(!a.name.toLowerCase().startsWith(skillQuery)) -
          Number(!b.name.toLowerCase().startsWith(skillQuery)),
      )
      .slice(0, 20)
      .map((skill) => ({
        label: trigger.kind === "skill" ? `$${skill.name}` : `skill:${skill.name}`,
        detail: skill.shortDescription ?? skill.description ?? "",
        replacement: `$${skill.name} `,
      }));
    if (trigger.kind === "skill") return skillItems;
    const items: MenuItem[] = [];
    if ("model".includes(query)) {
      items.push({ label: "/model", detail: t`Pick the model`, replacement: "", run: modelPicker });
    }
    if (trigger.rangeStart === 0 && scope.sideChats) {
      for (const name of ["btw", "side"]) {
        if (!name.includes(query)) continue;
        items.push({
          label: `/${name}`,
          detail: t`Ask a side question in a side chat that knows this thread`,

          replacement: `/${name} `,
        });
      }
    }
    if (trigger.rangeStart === 0 && provider) {
      const commands = getProviderSlashCommandsForSlashMenu(
        resolveProviderSlashCommandsForCwd(provider, scope.cwd),
        resolveProviderSkillsForCwd(provider, scope.cwd),
      );
      for (const command of commands) {
        if (!command.name.toLowerCase().includes(query)) continue;
        if (command.name === "compact" && !scope.conversation) continue;
        items.push({
          label: `/${command.name}`,
          detail: command.description ?? "",
          replacement: `/${command.name} `,
        });
      }
    }
    return [...items, ...skillItems];
  }

  /** Lists what the word at the cursor can become, above the composer. */
  function drawComposerMenu(frame: Frame, rect: Rect, draftKey: string, scope: ComposerScope) {
    if (!composerPart) return;
    const value = ui.composer.get(draftKey) ?? "";
    const cursor = composerPart.state.cursor;
    const trigger = isInsideMarkdownCode(value, cursor)
      ? null
      : detectComposerTrigger(value, cursor);
    if (!trigger || trigger.kind === "hash-reference") return;
    const key = triggerKey(trigger);
    if (ui.menuDismissed === key) return;
    if (ui.menuFor !== key) {
      ui.menuFor = key;
      ui.menuIndex = 0;
    }
    const items = menuItems(trigger, scope);
    if (items.length === 0) return;
    ui.menuIndex = Math.max(0, Math.min(ui.menuIndex, items.length - 1));
    composerMenu = { draftKey, trigger, items };
    const shown = Math.min(8, items.length);
    const top = Math.max(0, Math.min(ui.menuIndex - shown + 1, items.length - shown));
    const box = {
      x: rect.x,
      y: Math.max(0, rect.y - shown - 2),
      columns: rect.columns,
      rows: shown + 2,
    };
    paint(frame, box, {});
    const inner = drawPanel(frame, box, { style: frame.theme.muted });
    items.slice(top, top + shown).forEach((item, index) => {
      const y = inner.y + index;
      const selected = top + index === ui.menuIndex;
      const line = { x: inner.x, y, columns: inner.columns, rows: 1 };
      if (selected) paint(frame, line, frame.theme.selection);
      const base = selected ? frame.theme.selection : {};
      const label = truncate(item.label, Math.max(8, Math.floor(inner.columns / 2)));
      text(
        frame,
        inner.x + 1,
        y,
        label,
        item.replacement === null ? { ...base, ...frame.theme.muted } : base,
      );
      const room = inner.columns - widthOf(label) - 4;
      if (item.detail && room > 4) {
        text(frame, inner.x + 3 + widthOf(label), y, truncate(item.detail, room), {
          ...base,
          ...frame.theme.muted,
        });
      }
    });
  }

  /** Up/Down move through the composer's menu, Tab or Enter picks, Esc hides it until the word changes. */
  function composerMenuKeys(key: Key): boolean {
    const menu = composerMenu;
    if (!menu || !inComposer()) return false;
    if (matchesShortcut(key, "down") || matchesShortcut(key, "ctrl+n")) ui.menuIndex++;
    else if (matchesShortcut(key, "up") || matchesShortcut(key, "ctrl+p")) ui.menuIndex--;
    else if (matchesShortcut(key, "escape")) ui.menuDismissed = triggerKey(menu.trigger);
    else if (matchesShortcut(key, "tab") || matchesShortcut(key, "enter")) {
      const item = menu.items[ui.menuIndex];
      if (!item || item.replacement === null || !composerPart) return true;
      const value = ui.composer.get(menu.draftKey) ?? "";
      // A trailing space already there takes the place of the one the replacement ends with.
      const end =
        item.replacement.endsWith(" ") && value[menu.trigger.rangeEnd] === " "
          ? menu.trigger.rangeEnd + 1
          : menu.trigger.rangeEnd;
      const next = replaceTextRange(value, menu.trigger.rangeStart, end, item.replacement);
      ui.composer.set(menu.draftKey, next.text);
      composerPart.api.setValue(next.text);
      composerPart.state.cursor = next.cursor;
      item.run?.();
    } else return false;
    return true;
  }

  function drawComposer(
    frame: Frame,
    rect: Rect,
    draftKey: string,
    placeholder: string,
    onSubmit: (message: string) => void,
    scope?: ComposerScope,
    id = "composer",
  ) {
    const focused = isFocused(id);
    if (focused) {
      if (ui.lastComposer !== id) ui.vim = createVim();
      ui.lastComposer = id;
    } else if (ui.lastComposer === id) ui.lastComposer = null;
    const normal = settings.vim && ui.vim.mode === "normal";
    const raised = surface(frame);
    // A raised block where the terminal's background is known; a border where it isn't.
    let inner: Rect;
    if (raised) {
      paint(frame, rect, raised);
      const bar = {
        ...raised,
        ...(!focused ? frame.theme.muted : normal ? frame.theme.warning : frame.theme.primary),
      };
      for (let y = rect.y; y < rect.y + rect.rows; y++) text(frame, rect.x, y, "▌", bar);
      inner = { x: rect.x + 1, y: rect.y + 1, columns: rect.columns - 2, rows: rect.rows - 2 };
    } else {
      inner = drawPanel(frame, rect, {
        style: focused ? frame.theme.focusBorder : frame.theme.muted,
      });
    }
    Textarea.Root(
      frame,
      {
        id,
        label: t({ context: "noun, the message box" })`Message`,
        autoFocus: id === "composer",
        tabIndex: id === "composer" ? 0 : 4,
        value: ui.composer.get(draftKey) ?? "",
        placeholder,
        onValueChange: (value, details) => {
          const before = ui.composer.get(draftKey) ?? "";
          // Typing adds one character at a time; more at once is a paste, and a dropped file
          // arrives as its pasted path.
          if (value.length > before.length + 1) {
            let start = 0;
            while (start < before.length && before[start] === value[start]) start++;
            const pasted = value.slice(start, value.length - (before.length - start));
            const images = pastedImages(pasted);
            if (images) {
              details.cancel();
              attachImages(draftKey, images);
              redraw();
              return;
            }
          }
          ui.composer.set(draftKey, value);
        },
        onSubmit: (value) => {
          const message = value.trim();
          if (!message) return;
          ui.composer.set(draftKey, "");
          onSubmit(message);
          redraw();
        },
      },
      (root) => {
        // The trap focuses its first part; the composer is where typing should start.
        if (!ui.composerFocused && id === "composer") {
          ui.composerFocused = true;
          focus("composer");
        }
        if (focused) {
          composerEditor = {
            ...root.api,
            after: () => root.state.value.get().slice(root.state.cursor),
            cut: (length) => {
              // The value is controlled: edits read it from props until the next draw, so a
              // multi-key delete sees stale text. One replacement keeps it a single change.
              const value = root.state.value.get();
              const at = root.state.cursor;
              root.api.setValue(value.slice(0, at) + value.slice(at + length));
              root.state.cursor = at;
            },
          };
          composerPart = root;
        }
        text(frame, inner.x + 1, inner.y, normal ? "❮" : "❯", {
          ...raised,
          ...(!focused ? frame.theme.muted : normal ? frame.theme.warning : frame.theme.primary),
        });
        Textarea.Field(root, { ...inner, x: inner.x + 3, columns: inner.columns - 4 });
      },
    );
    const images = ui.images.get(draftKey) ?? [];
    if (images.length > 0) {
      const names = images.map((image) => image.name).join(" · ");
      const hint = keymap().label("tui.attach", keyContext());
      const count = images.length;
      const listed = t`${plural({ count }, { "=1": "image", other: part`${{ count }} images` })}: ${{ names }}`;
      const line = ` ${listed}${hint ? ` · ${t`${{ shortcut: hint }} to change`}` : ""} `;
      text(frame, rect.x + 2, rect.y, truncate(line, rect.columns - 4), {
        ...raised,
        ...frame.theme.muted,
      });
    }
    if (focused && !normal && scope) {
      if (scope.cwd && scope.instanceId) {
        atoms.get(
          providerWorkspaceSnapshotRefresh({
            environmentId: scope.environmentId,
            instanceId: scope.instanceId,
            cwd: scope.cwd,
          }),
        );
      }
      drawComposerMenu(frame, rect, draftKey, scope);
    }
  }

  function composerRows(draftKey: string, columns: number) {
    const value = ui.composer.get(draftKey) ?? "";
    const lines = value
      .split("\n")
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / Math.max(1, columns))), 0);
    return Math.min(6, Math.max(1, lines)) + 2;
  }

  /** Under the composer: the model and modes the next turn uses, and what is running. */
  function drawStatus(
    frame: Frame,
    rect: Rect,
    selection: ModelSelection | null,
    environmentId: EnvironmentId | null,
    projectId: ProjectId | null,
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
    options: {
      readonly held?: ModelSelection | undefined;
      readonly running?: boolean;
      /** The run waits on an answer from you rather than working. */
      readonly waiting?: boolean;
      /** The thread whose run started with settings to compare against. */
      readonly runKey?: string;
    } = {},
  ) {
    const serverConfig = config(environmentId);
    const model = findModelOption(
      serverConfig,
      buildModelOptions(serverConfig, selection, projectId),
      selection,
    );
    const effort = selection?.options?.find(
      (option) => option.id === "reasoningEffort" || option.id === "effort",
    )?.value;
    const held = options.held
      ? findModelOption(
          serverConfig,
          buildModelOptions(serverConfig, options.held, projectId),
          options.held,
        )
      : null;
    // What the run started with; a setting changed since applies from the next turn.
    const now = [
      selection?.model ?? "",
      typeof effort === "string" ? effort : "",
      runtimeMode,
      interactionMode,
    ];
    let started: string[] | undefined;
    if (options.runKey !== undefined) {
      if (!options.running) ui.runSettings.delete(options.runKey);
      else if (!ui.runSettings.has(options.runKey)) ui.runSettings.set(options.runKey, now);
      else started = ui.runSettings.get(options.runKey);
    }
    const next = (index: number, label: string) =>
      started && started[index] !== now[index] ? t`${{ label }} (next turn)` : label;
    const nextStyle = (index: number, style: StyleInput) =>
      started && started[index] !== now[index] ? frame.theme.warning : style;
    const planChanged = started !== undefined && started[3] !== now[3];
    const segments: Array<readonly [string, StyleInput]> = [
      [
        next(0, model ? model.shortName : (selection?.model ?? t`no model`)),
        nextStyle(0, frame.theme.heading),
      ],
      ...(model ? ([[model.providerLabel, frame.theme.muted]] as const) : []),
      ...(typeof effort === "string"
        ? ([[next(1, effort), nextStyle(1, frame.theme.muted)]] as const)
        : []),
      [next(2, runtimeModeLabel(runtimeMode)), nextStyle(2, frame.theme.muted)],
      ...(interactionMode === "plan" || planChanged
        ? ([
            [
              next(
                3,
                interactionMode === "plan"
                  ? t({ context: "plan mode is on" })`Plan`
                  : t({ context: "plan mode is off" })`No plan`,
              ),
              nextStyle(3, frame.theme.info),
            ],
          ] as const)
        : []),
      ...(held
        ? ([[t`→ ${{ model: held.shortName }} next turn`, frame.theme.warning]] as const)
        : []),
    ];
    let x = rect.x + 1;
    const end = rect.x + rect.columns;
    if (options.running) {
      x = text(
        frame,
        x,
        rect.y,
        [
          options.waiting ? t`waiting for you` : t({ context: "an agent's run state" })`working`,
          t`${{ shortcut: "ctrl+x" }} stops`,
        ].join(" · "),
        frame.theme.muted,
      );
      x = text(frame, x, rect.y, "   ", {});
    }
    segments.forEach(([label, style], index) => {
      if (x >= end) return;
      if (index > 0) x = text(frame, x, rect.y, " · ", frame.theme.muted);
      x = text(frame, x, rect.y, truncate(label, Math.max(1, end - x)), style);
    });
  }

  /** `titled` false leaves the title to a tile's border. */
  function drawThread(frame: Frame, rect: Rect, thread: EnvironmentThreadShell, titled = true) {
    const columns = rect.columns;
    const subagents = threads.filter(
      (candidate) =>
        candidate.environmentId === thread.environmentId &&
        candidate.lineage.parentThreadId === thread.id &&
        candidate.lineage.relationshipToParent === "subagent",
    );
    pending = requests.pendingFor(atoms, thread, subagents);
    const current = pending[0];
    const cardRows = current ? requests.cardHeight(current, columns - 6) + 2 : 0;
    const key = keyOf(thread);
    const inputRows = composerRows(key, columns - 6);
    const [title, rule, transcript, card, input, status] = cut(rect, "rows", [
      titled ? 1 : 0,
      titled ? 1 : 0,
      -1,
      cardRows,
      inputRows,
      1,
    ]);
    const projectTitle = project(thread.environmentId, thread.projectId)?.title ?? "";
    const { marker } = threadMarker(thread, new Date().toISOString());
    visitWhenConnected(thread, marker, connectedEnvironments.has(thread.environmentId));
    if (titled) {
      text(
        frame,
        title.x + 1,
        title.y,
        marker === "working" ? spinner(Date.now()) : markerGlyph(settings.icons, marker),
        frame.theme.primary,
      );
      drawSpread(
        frame,
        { ...title, x: title.x + 3, columns: title.columns - 4 },
        title.y,
        thread.lineage.sideChat ? `↳ ${thread.title}` : thread.title,
        { bold: true },
        [thread.lineage.sideChat ? t`side chat` : null, projectTitle, thread.branch]
          .filter(Boolean)
          .join(" · "),
        frame.theme.muted,
      );
      text(frame, rule.x, rule.y, "─".repeat(rule.columns), frame.theme.muted);
    }
    drawTranscript(frame, transcript, thread);
    if (current) {
      pane(
        frame,
        card,
        {
          id: CARD_ID,
          tabIndex: -1,
          keys: (key) => (requests.keys(key, current) ? (redraw(), true) : false),
        },
        (focused) => {
          const tone = focused ? frame.theme.focusBorder : frame.theme.warning;
          const inner = drawPanel(frame, card, {
            style: tone,
            title: current.kind === "approval" ? t`Needs approval` : t`Question`,
            titleStyle: { ...tone, bold: true },
          });
          requests.draw(
            frame,
            { ...inner, x: inner.x + 1, columns: inner.columns - 2 },
            current,
            pending.length - 1,
            current.thread.id !== thread.id,
            focused,
          );
        },
      );
    }
    drawComposer(
      frame,
      input,
      key,
      current?.kind === "approval"
        ? t`An approval is waiting: a message denies it with feedback`
        : t`Message ${{ title: thread.title }}`,
      (message) => void send(thread, message),
      {
        environmentId: thread.environmentId,
        cwd: threadFolder(thread)?.cwd ?? null,
        instanceId: (ui.heldSwitches.get(key) ?? thread.modelSelection)?.instanceId ?? null,
        conversation: true,
        sideChats: sideChatUnavailable(thread) === null,
      },
    );
    const held = ui.heldSwitches.get(key);
    const running = atoms.get(feedAtom(refOf(thread))).running;
    if (held && !running) {
      ui.heldSwitches.delete(key);
      void setModel(thread, held);
    }
    drawStatus(
      frame,
      status,
      thread.modelSelection,
      thread.environmentId,
      thread.projectId,
      thread.runtimeMode,
      thread.interactionMode,
      { held, running, waiting: marker === "needs", runKey: key },
    );
  }

  /** Home: the new-thread draft, as desktop shows it, a question over a message box. */
  function drawDraft(frame: Frame, rect: Rect) {
    pending = [];
    if (ui.draft === null) beginDraft();
    const draft = ui.draft!;
    // Opened before the projects arrived: the draft takes one as soon as there is one.
    if (draft.projectId === null) {
      const start = startingProject();
      if (start) {
        draft.environmentId = start.environmentId;
        draft.projectId = start.id;
      }
    }
    const resolved = draftSettings(draft);
    const columns = Math.max(20, Math.min(rect.columns - 4, 100));
    const x = rect.x + Math.floor((rect.columns - columns) / 2);
    const inputRows = composerRows(DRAFT_KEY, columns - 6);
    const height = 2 + inputRows + 1 + 2 + 1;
    let y = rect.y + Math.max(0, Math.floor((rect.rows - height) / 2) - 1);
    const centered = (parts: ReadonlyArray<readonly [string, StyleInput]>) => {
      const fitted = parts.map(
        ([part, style], index) =>
          [index === 1 ? truncate(part, Math.max(4, columns - 30)) : part, style] as const,
      );
      let at =
        x + Math.max(0, Math.floor((columns - widthOf(fitted.map(([part]) => part).join(""))) / 2));
      for (const [part, style] of fitted) {
        text(frame, at, y, part, style);
        at += widthOf(part);
      }
    };
    // One sentence to translate, cut where the project goes so its name can be bold.
    const slot = "\u0000";
    const [before = "", after = ""] = t`What should we build in ${{ project: slot }}?`.split(slot);
    centered(
      resolved.project
        ? [
            [before, {}],
            [resolved.project.title, { bold: true }],
            [after, {}],
          ]
        : [[t`Choose a project to start: ${{ shortcut: "leader o" }}`, {}]],
    );
    y += 2;
    pane(frame, { ...rect, rows: 0 }, { id: "transcript", tabIndex: -1 }, () => {});
    drawComposer(
      frame,
      { x, y, columns, rows: inputRows },
      DRAFT_KEY,
      t`Ask anything, or describe the change`,
      (message) => void sendDraft(message, false),
      draft.environmentId
        ? {
            environmentId: draft.environmentId,
            cwd: resolved.project?.workspaceRoot ?? null,
            instanceId: resolved.model?.instanceId ?? null,
            conversation: false,
            sideChats: false,
          }
        : undefined,
    );
    y += inputRows;
    drawStatus(
      frame,
      { x, y, columns, rows: 1 },
      resolved.model,
      draft.environmentId,
      draft.projectId,
      resolved.runtimeMode,
      draft.interactionMode,
    );
    y += 2;
    const where = [
      workspaceLabel(draft, resolved),
      draft.group ? t`in ${{ group: draft.group.name }}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    text(frame, x + 1, y, truncate(where, columns - 2), frame.theme.muted);
    y += 1;
    // Spelled for where the focus is: Space types in the message box, so its leader is Ctrl+Space.
    const context = keyContext();
    const keyFor = (command: KeybindingCommand) => keymap().label(command, context);
    const leaderHints = (
      [
        ["tui.draftSettings", t({ context: "hint, opens draft settings" })`settings`],
        ["modelPicker.toggle", t({ context: "hint, opens the model picker" })`model`],
        ["tui.runMode", t({ context: "hint, opens the run mode picker" })`run mode`],
      ] as const
    ).flatMap(([command, label]) => {
      const keys = keyFor(command);
      return keys ? [[keys, label] as Hint] : [];
    });
    drawHints(frame, x + 1, y, columns - 2, [
      isFocused("composer")
        ? ["enter", t({ context: "key hint, what the key does" })`send`]
        : ["i", t`write a message`],

      ...leaderHints,
    ]);
  }

  /** A new thread that hasn't started: why, and what you can do about it. */
  function drawQueued(frame: Frame, rect: Rect, item: QueuedThread) {
    pending = [];
    const environmentLabel = registry
      .get(connectionSummaryAtom)
      .environments.find((environment) => environment.environmentId === item.environmentId)?.label;
    const [title, rule, body, status] = cut(rect, "rows", [1, 1, -1, 1]);
    const failed = item.error !== null;
    text(
      frame,
      title.x + 1,
      title.y,
      failed ? "✗" : "◷",
      failed ? frame.theme.destructive : frame.theme.warning,
    );
    drawSpread(
      frame,
      { ...title, x: title.x + 3, columns: title.columns - 4 },
      title.y,
      item.title,
      { bold: true },
      [project(item.environmentId, item.projectId)?.title, environmentLabel]
        .filter(Boolean)
        .join(" · "),
      frame.theme.muted,
    );
    text(frame, rule.x, rule.y, "─".repeat(rule.columns), frame.theme.muted);
    const keys = (key: Key) => {
      const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : "";
      if (ch === "r") retryQueued(item);
      else if (ch === "e") editQueued(item);
      else if (ch === "d") discardQueued(item);
      else if (ch === "h") app!.focus("sidebar");
      else return false;
      redraw();
      return true;
    };
    pane(frame, body, { id: "transcript", tabIndex: 2, keys }, () => {
      const left = body.x + 2;
      const columns = body.columns - 4;
      const state = failed
        ? t`Couldn't start: ${{ error: item.error ?? "" }}`
        : delivering.has(item.threadId)
          ? t`Starting…`
          : connectedEnvironments.has(item.environmentId)
            ? t`Starting soon…`
            : environmentLabel
              ? t`Waiting for ${{ machine: environmentLabel }} to connect. It starts by itself.`
              : t`Waiting for its machine to connect. It starts by itself.`;
      text(
        frame,
        left,
        body.y + 1,
        truncate(state, columns),
        failed ? frame.theme.destructive : frame.theme.warning,
      );
      drawHints(frame, left, body.y + 2, columns, [
        ["r", t`retry now`],
        ["e", t`edit as a draft`],
        ["d", t({ context: "key hint, what the key does" })`discard`],
      ]);
      const raised = surface(frame);
      const lines = wrap(item.text, Math.max(1, columns - 2)).slice(0, Math.max(0, body.rows - 6));
      lines.forEach((line, index) => {
        const y = body.y + 4 + index;
        if (raised) paint(frame, { x: left, y, columns, rows: 1 }, raised);
        text(frame, left, y, "▌", { ...raised, ...frame.theme.primary });
        text(frame, left + 2, y, line, raised ?? {});
      });
    });
    drawStatus(
      frame,
      status,
      item.modelSelection,
      item.environmentId,
      item.projectId,
      item.runtimeMode,
      item.interactionMode,
    );
  }

  function drawPairing(frame: Frame) {
    const muted = frame.theme.muted;
    const ownServer = atoms.get(ownServerStatusAtom);
    const [, title, hint, field, , status] = cut(frame.rect, "rows", [-1, 2, 2, 1, 1, -1]);
    text(frame, 2, title.y, "T3 Code", frame.theme.heading);
    text(
      frame,
      2,
      hint.y,
      truncate(
        ownServer === "failed"
          ? t`The ${{ product: "T3 Code" }} server won't start. Run ${{ command: "`t3 serve`" }} to see why, or paste a pairing URL and press ${{ key: "enter" }}.`
          : ownServer !== null
            ? t`Starting the ${{ product: "T3 Code" }} server… To use another machine's instead, paste a pairing URL from ${{ command: "`t3 pair`" }} and press ${{ key: "enter" }}.`
            : t`No ${{ product: "T3 Code" }} server is running here. Start one and this connects, or paste a pairing URL from ${{ command: "`t3 pair`" }} and press ${{ key: "enter" }}.`,
        frame.rect.columns - 4,
      ),
      muted,
    );
    Input.Root(
      frame,
      {
        id: "pairing-url",
        label: t`Pairing URL`,
        agent: "secret",
        autoFocus: true,
        value: ui.pairingUrl,
        placeholder: "https://host:port/pair#token=…",
        onValueChange: (value) => {
          ui.pairingUrl = value;
        },
        onSubmit: (value) => {
          if (value.trim() && !ui.pairing) void pair(value);
        },
      },
      (root) => Input.Field(root, { ...field, x: 2, columns: frame.rect.columns - 4 }),
    );
    text(frame, 2, status.y, ui.notice, muted);
  }

  async function pair(url: string) {
    ui.pairing = true;
    notice(t`Pairing…`);
    const result = await runAtomCommand(registry, connectPairingUrl, url.trim());
    ui.pairing = false;
    notice(
      result._tag === "Success"
        ? t`Paired.`
        : t`Pairing failed: check the URL and that the server is reachable.`,
    );
  }

  function drawHeader(
    frame: Frame,
    rect: Rect,
    environments: ReadonlyArray<{ label: string; phase: string }>,
  ) {
    const now = new Date().toISOString();
    const openKey = ui.open?.kind === "thread" ? threadKey(ui.open.ref) : null;
    const markers = order.map((thread) => [thread, threadMarker(thread, now).marker] as const);
    const elsewhere = markers.filter(
      ([thread, marker]) => keyOf(thread) !== openKey && marker === "needs",
    );
    const working = markers.filter(([, marker]) => marker === "working").length;
    const raised = surface(frame);
    if (raised) paint(frame, rect, raised);
    const on = raised ?? {};
    let x = rect.x + 1;
    x = text(frame, x, rect.y, "T3 Code", { ...on, ...frame.theme.primary });
    for (const environment of environments) {
      const connected = environment.phase === "connected";
      x = text(frame, x, rect.y, "  ", on);
      x = text(frame, x, rect.y, connected ? "●" : "○", {
        ...on,
        ...(connected ? frame.theme.success : frame.theme.warning),
        bold: false,
      });
      x = text(
        frame,
        x,
        rect.y,
        ` ${environment.label}${connected ? "" : ` ${environment.phase === "backoff" ? t`reconnecting` : environment.phase}`}`,
        { ...on, ...frame.theme.muted },
      );
    }
    let right = rect.x + rect.columns - 1;
    if (elsewhere.length > 0) {
      const count = elsewhere.length;
      const label = ` ${t`${plural({ count }, { one: part`${{ count }} needs you`, other: part`${{ count }} need you` })}`} · leader n `;
      right -= widthOf(label);
      text(frame, right, rect.y, label, { ...frame.theme.warning, inverse: true });
      right -= 2;
    }
    if (working > 0) {
      animating = true;
      const count = working;
      const label = t`${plural({ count }, { one: part`${{ count }} working`, other: part`${{ count }} working` })}`;
      right -= widthOf(label);
      text(frame, right, rect.y, label, { ...on, ...frame.theme.muted });
      text(frame, right - 2, rect.y, spinner(Date.now()), { ...on, ...frame.theme.primary });
    }
  }

  function drawFooter(frame: Frame, rect: Rect) {
    const x = rect.x + 1;
    const columns = rect.columns - 2;
    if (ui.sequence) {
      const LEADER_HINTS: ReadonlyArray<Hint> = [
        ...sequenceHints(ui.sequence.candidates, ui.sequence.pressed),
        ["esc", t({ context: "key hint, what the key does" })`cancel`],
      ];
      const badge = " LEADER ";
      text(frame, x, rect.y, badge, { ...frame.theme.primary, inverse: true });
      const room = columns - badge.length - 1;
      const width = LEADER_HINTS.reduce(
        (sum, [k, label]) => sum + widthOf(k) + widthOf(label) + 4,
        0,
      );
      if (width - 3 <= room) {
        drawHints(frame, x + badge.length + 1, rect.y, room, LEADER_HINTS);
        return;
      }
      // Too narrow for one row: every key in a panel above the footer, as which-key shows them.
      const cell = Math.max(...LEADER_HINTS.map(([k, label]) => widthOf(k) + widthOf(label) + 4));
      const perRow = Math.max(1, Math.floor((frame.rect.columns - 4) / cell));
      const rows = Math.ceil(LEADER_HINTS.length / perRow);
      const panel = {
        x: 0,
        y: rect.y - rows - 2,
        columns: frame.rect.columns,
        rows: rows + 2,
      };
      paint(frame, panel, surface(frame) ?? {});
      const inner = drawPanel(frame, panel, { style: frame.theme.muted, title: " leader " });
      LEADER_HINTS.forEach((hint, index) => {
        drawHints(
          frame,
          inner.x + 1 + (index % perRow) * cell,
          inner.y + Math.floor(index / perRow),
          cell,
          [hint],
          surface(frame) ?? {},
        );
      });
      return;
    }
    if (ui.notice) {
      text(frame, x, rect.y, truncate(`› ${ui.notice}`, columns), frame.theme.info);
      return;
    }
    const context = keyContext();
    const bound = (...commands: KeybindingCommand[]) =>
      commands.map((command) => keymap().label(command, context) ?? "–").join("/");
    const entryHints: Hint[] = [
      [
        bound("tui.transcript.lineDown", "tui.transcript.lineUp"),
        t({ context: "key hint, what the key does" })`scroll`,
      ],
      [
        bound("tui.entry.next", "tui.entry.previous"),
        t({ context: "key hint, what the key does" })`entries`,
      ],
      [bound("tui.entry.toggle"), t({ context: "key hint, what the key does" })`expand`],
      [bound("tui.entry.open"), t({ context: "key hint, what the key does" })`open`],
      [bound("tui.entry.copy"), t({ context: "key hint, what the key does" })`copy`],
      [bound("tui.entry.copyCode"), t({ context: "key hint, what the key does" })`code`],
      [
        bound("tui.transcript.halfPageDown", "tui.transcript.halfPageUp"),
        t({ context: "key hint, what the key does" })`page`,
      ],
    ];
    const sideHint: Hint =
      settings.layout !== "tiles"
        ? ["h", t({ context: "key hint, what the key does" })`sidebar`]
        : [
            settings.vim ? "hjkl 1–4" : "alt+hjkl",
            t({ context: "key hint, what the key does" })`tiles`,
          ];
    const hints: ReadonlyArray<Hint> = vimNormal()
      ? [
          ["i/a", t({ context: "key hint, what the key does" })`insert`],
          ["hjkl w b", t({ context: "key hint, what the key does" })`move`],
          ["x dd", t({ context: "key hint, what the key does" })`delete`],
          ["enter", t({ context: "key hint, what the key does" })`send`],
          ["esc", t({ context: "key hint, what the key does" })`transcript`],
          ["space", "leader"],
        ]
      : composerMenu && inComposer()
        ? [
            ["↑↓", t({ context: "key hint, what the key does" })`choose`],
            ["tab/enter", t({ context: "key hint, what the key does" })`insert`],
            ["esc", t({ context: "key hint, what the key does" })`hide`],
          ]
        : inComposer()
          ? [
              ["enter", t({ context: "key hint, what the key does" })`send`],
              ["shift+enter", t`new line`],
              [
                "esc",
                settings.vim
                  ? t({ context: "key hint, vim's normal mode" })`normal`
                  : t({ context: "key hint, what the key does" })`transcript`,
              ],

              ["ctrl+hjkl", t({ context: "key hint, what the key does" })`panes`],
              ["ctrl+space", "leader"],
              ["ctrl+p", t({ context: "key hint, what the key does" })`palette`],
            ]
          : isFocused(CARD_ID)
            ? [
                ["↑↓", t({ context: "key hint, what the key does" })`choose`],
                ["enter", t({ context: "key hint, what the key does" })`answer`],
                ["esc", t`back to composer`],
                ["ctrl+x", t({ context: "key hint, what the key does" })`interrupt`],
              ]
            : isFocused("sidebar")
              ? [
                  ["j/k", t({ context: "key hint, what the key does" })`move`],
                  ["enter", t({ context: "key hint, what the key does" })`open`],
                  ["x", t({ context: "key hint, what the key does" })`mark`],
                  ["s", t({ context: "key hint, what the key does" })`settle`],
                  ["a", t({ context: "key hint, what the key does" })`archive`],
                  ["o", t({ context: "key hint, what the key does" })`options`],
                  ["space", "leader"],
                  ["i", t({ context: "key hint, what the key does" })`compose`],
                  ["ctrl+p", t({ context: "key hint, what the key does" })`palette`],
                ]
              : isFocused("transcript") && ui.open?.kind === "queued"
                ? [
                    ["r", t({ context: "key hint, what the key does" })`retry`],
                    ["e", t({ context: "key hint, what the key does" })`edit`],
                    ["d", t({ context: "key hint, what the key does" })`discard`],
                    ["h", t({ context: "key hint, what the key does" })`sidebar`],
                    ["ctrl+p", t({ context: "key hint, what the key does" })`palette`],
                  ]
                : isFocused(SIDE_ID)
                  ? [
                      ...entryHints.slice(0, 4),
                      ...(sideThread()?.lineage.sideChat
                        ? ([["i", t({ context: "key hint, what the key does" })`reply`]] as Hint[])
                        : []),
                      ["h", t({ context: "key hint, what the key does" })`parent`],
                      ["q", t({ context: "key hint, what the key does" })`close`],
                    ]
                  : isFocused(CHANGES_ID)
                    ? [
                        ...((ui.changesView === "turns"
                          ? [
                              ["enter", t({ context: "key hint, what the key does" })`open`],
                              ["r", t({ context: "key hint, what the key does" })`revert`],
                            ]
                          : [
                              ["j/k", t({ context: "key hint, what the key does" })`files`],
                              ["enter", t({ context: "key hint, what the key does" })`diff`],
                            ]) as Hint[]),
                        ["c", t`commit/push`],
                        ["< >", t({ context: "key hint, what the key does" })`views`],
                        ["h", t({ context: "key hint, what the key does" })`thread`],
                        ["q", t({ context: "key hint, what the key does" })`close`],
                        ...(sideThread()
                          ? ([
                              ["[ ]", t({ context: "key hint, what the key does" })`subagent`],
                            ] as Hint[])
                          : []),
                        ["space", "leader"],
                      ]
                    : isFocused("transcript")
                      ? [
                          ...entryHints,
                          sideHint,
                          ["space", "leader"],
                          ["i", t({ context: "key hint, what the key does" })`compose`],
                        ]
                      : [
                          ["space", "leader"],
                          ["ctrl+p", t({ context: "key hint, what the key does" })`palette`],
                        ];
    drawHints(frame, x, rect.y, columns, hints);
  }

  function view(frame: Frame) {
    animating = false;
    const summary = atoms.get(connectionSummaryAtom);
    if (summary.ready && summary.environments.length === 0) {
      // Only Ctrl+C from the app's keys: the rest assume a server. Unhandled, it exits with 130.
      const quit = (key: Key) => {
        if (!matchesShortcut(key, "ctrl+c")) return false;
        app!.stop();
        return true;
      };
      shell(frame, { id: "pairing", keysFirst: quit }, () => drawPairing(frame));
      atoms.endFrame();
      return;
    }
    connectedEnvironments = new Set(
      summary.environments
        .filter((environment) => environment.phase === "connected")
        .map((environment) => environment.environmentId),
    );
    threads = atoms.get(threadShells.visibleThreadShellsAtom);
    const built = buildSidebar({
      threads,
      delegatedUnderParent: atoms.get(threadShells.delegatedUnderParentAtom),
      now: new Date().toISOString(),
      collapsed: ui.collapsed,
      queued: outbox.list(),
    });
    sidebarRows = built.rows;
    order = built.order;
    drainOutbox();
    watchAttention();
    if (ui.open === null) ui.open = { kind: "draft" };
    if (ui.sidebarKey === null && sidebarRows[0]) ui.sidebarKey = sidebarRows[0].key;

    composerMenu = null;
    shell(frame, { id: "shell", keysFirst }, () => {
      const [header, body, footer] = cut(frame.rect, "rows", [1, -1, 1]);
      drawHeader(frame, header, summary.environments);
      const layout = body.columns < 100 && settings.layout === "tiles" ? "focus" : settings.layout;
      if (layout === "default") {
        const sidebarColumns = Math.min(38, Math.max(24, Math.floor(body.columns / 4)));
        const [side, gap, main] = cut(body, "columns", [sidebarColumns, 1, -1]);
        drawSidebar(frame, { ...side, y: side.y + 1, rows: side.rows - 1 });
        for (let y = gap.y; y < gap.y + gap.rows; y++)
          text(frame, gap.x, y, "│", frame.theme.muted);
        drawMain(frame, { ...main, x: main.x + 1, columns: main.columns - 2 }, summary.ready);
      } else if (layout === "focus" || ui.zoomed) {
        const [tabs, main] = cut(body, "rows", [1, -1]);
        drawTabs(frame, tabs);
        drawMain(frame, { ...main, x: main.x + 1, columns: main.columns - 2 }, summary.ready);
      } else {
        drawTiles(frame, body, summary.ready);
      }
      drawFooter(frame, footer);
      // Over the layout rather than instead of it: the transcript keeps the focus underneath.
      if (ui.pager) {
        const rect = { ...body, rows: body.rows + 1 };
        paint(frame, rect, {});
        drawPager(frame, rect, ui.pager);
      }
      if (ui.picker)
        drawPicker(frame, ui.picker, () => {
          ui.picker = null;
          redraw();
        });
    });
    // Saved when the text or the draft's settings change, not on every frame.
    const current = JSON.stringify([[...ui.composer], ui.draft]);
    if (current !== savedDrafts) {
      savedDrafts = current;
      drafts.save({ composer: Object.fromEntries(ui.composer), draft: ui.draft });
    }
    atoms.endFrame();
  }

  app = run({
    view,
    mouse: settings.mouse ? { motion: false } : false,
    ...(options.notifier ? { input: options.notifier.input } : {}),
  });
  redraw = () => app?.redraw();

  // Spinners and elapsed times move only while something on screen works; idle, nothing redraws.
  let ticker: ReturnType<typeof setTimeout>;
  const tick = () => {
    if (ui.notice && Date.now() - ui.noticeAt > NOTICE_MS) {
      ui.notice = "";
      app?.redraw();
    }
    if (animating) app?.redraw();
    ticker = setTimeout(tick, animating ? SPIN_MS : 1000);
  };
  ticker = setTimeout(tick, 1000);

  if (options.pairingUrl) void pair(options.pairingUrl);

  return {
    app,
    dispose: () => {
      clearTimeout(ticker);
      outbox.dispose();
      drafts.flush();
      atoms.dispose();
    },
  };
}

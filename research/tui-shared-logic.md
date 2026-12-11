# Shared client logic for the TUI's core features

Research for [Huijiro/t3code#11](https://github.com/Huijiro/t3code/issues/11) (map: [#10](https://github.com/Huijiro/t3code/issues/10)).
Read against commit `c4395e772f` (the `apps/tui` spike on top of upstream `7997e19e0a`). Every `path:line` below is at that commit.

## Short answer

`packages/client-runtime` has no React, React Native or DOM dependency
(`packages/client-runtime/package.json` lists `effect`, `gt-i18n`, contracts/shared/provider
packages and a few pure libraries; no `react`, no `@effect/atom-react`). Data, commands, and
most pure presentation logic are already shared. What sits in the apps is **orchestration glue**: small
modules that read atoms, call `runAtomCommand`, and keep a bit of UI state. In
`apps/mobile-nitro/src/state/*` that glue is mostly React-free and is the best template
for the TUI. `apps/web` keeps the same glue inside React components and zustand stores.

| Feature | Shared in client-runtime | App-only | What the TUI supplies / blockers |
| --- | --- | --- | --- |
| Feed presentation | `buildThreadFeed`, `deriveThreadFeedPresentation`, row labels, copy text, history load/merge | run-fold expansion controller (nitro, React-free), expanded-group/row sets, scroll | Expanded-ID sets in its own state; a `loadEarlierHistory` caller. **Web does not use the shared feed at all** |
| Approvals and questions | pending-request derivation, respond/dismiss commands, draft-answer helpers, `createChildThreadApprovalsAtom` | per-request draft atoms + "responding" lock (nitro `state/threadRequests.ts`, React-free) | Copy or extract nitro's 140-line module; no blocker |
| New thread | `startThreadTurn` with `bootstrap.createThread`/`prepareWorktree` (one call), `pendingThreadCreationShell`, outbox retry policy | draft store (web: 5,121-line zustand store), nitro `newChat.ts` + `threadOutbox.ts` (React-free but imports native platform, UIKit `alert`, push live-activity) | Project/model/branch choice state, a UUID source, optionally an offline outbox. Simplest path: skip the outbox and call `startTurn` with `bootstrap` directly |
| Model picker, run/plan mode | `setModelSelection`/`setRuntimeMode`/`setInteractionMode` commands, `rankModelPickerSearch`, model traits, `resolveUnstartedThreadModelSelection`, `managedRuntimeModeDenial`, shared `resolveNewThreadModelSelection` | model option list (nitro `modelOptions.ts`, React-free), web `runtimeModeConfig.ts` (imports `gt-react`, `lucide-react`) | Port nitro's `buildModelOptions`; write a small runtime-mode table without icons |
| Multi-thread | status, inbox order, settled/snooze, thread groups, ordered sections (`getThreadListV2OrderedSection`), triage outbox, relationships/children/subagents, visit tracker, activity announcement | `planForwardNavigation`/`attemptSettle` inside `Sidebar.tsx`; `settleAndAdvance.ts`/`advanceToNextThread.ts` are only module-level registries; notification coordinator is web-only and DOM-bound | Write "next thread" (~40 lines) from the shared ordered section; write a terminal notifier (bell / OSC 9) over the same shell atoms. The triage outbox defaults to in-memory storage; a file store is optional |
| Queue and steering | `resolveComposerDispatchMode`, `threadCanSteer`, `getUserQueuedThreadRuns`, `deriveThreadQueueWorkflowState`, `makeQueuedRunEditStore`, queue commands (`promoteQueuedRun`, `cancelQueuedRun`, `editQueuedRun`, `resumeThreadQueue`) | send glue (nitro `state/threads.ts` send function, web `useComposerSend.ts`), nitro `threadRun.ts` | A `followUpBehavior` preference and a send function like nitro's. Only `useThreadRunControls`/`useQueuedRunEdit` are React hooks; the rest is plain |

The non-React wiring cost is already paid: the spike's `createAtomView`
(`apps/tui/src/atomBridge.ts:8`) stands in for `useAtomValue`, and `runAtomCommand`
(`@t3tools/client-runtime/state/runtime`) stands in for `useAtomCommand`. Every factory the apps call
(`createThreadEnvironmentAtoms`, `createEnvironmentThreadDetailAtoms`,
`createEnvironmentThreadShellAtoms`, …) takes only an `AtomRuntime` and other atoms.

## How the apps wire the shared factories

`apps/web/src/state/threads.ts:28-58` is the model the TUI should copy almost line for line:

- `createThreadFamilyAtoms(runtime, environmentShell.stateAtom)` (`:28`)
- `createThreadEnvironmentAtoms(runtime, threadFamilies.snapshotAtom, environmentShell.statusAtom, environmentShell.commandHistoryAtom)` (`:36`). This returns **every thread command** (list below).
- `createEnvironmentThreadStateAtoms(runtime)`, then `createEnvironmentThreadDetailAtoms(stateAtom)` (`:42-46`). This provides `pendingRequestsAtom`, `threadAtom`, and more.
- `createEnvironmentThreadShellAtoms({ catalogValueAtom, connectionPhaseAtom, snapshotAtom, hiddenThreadTagsAtom, threadGroupsEnabledAtom })` (`:47`). This provides `childThreadInputsAtom` and the delegated-under-parent set (`packages/client-runtime/src/state/threadShell.ts:677`, `:927`).
- `createChildThreadApprovalsAtom(...)` (`:55`).

The only React use in that file is a convenience hook, `useEnvironmentThread` (`:63`).

The commands come from `createThreadEnvironmentAtoms` (`packages/client-runtime/src/state/threadCommands.ts:136`, entries `:267-547`):
`create`, `archive`/`unarchive`, `settle`/`unsettle`, `snooze`/`unsnooze`, `pin`/`unpin`,
`visit`, `markUnread`, `setModelSelection` (`:400`), `setRuntimeMode` (`:421`),
`setInteractionMode` (`:427`), `setGroup` (`:433`), `startTurn` (`:445`), `interruptTurn`
(`:451`), `respondToApproval` (`:457`), `respondToUserInput` (`:463`), `dismissUserInput`
(`:469`), `forkSideChat`, `mergeBack`, `resumeThreadQueue` (`:515`), `promoteQueuedRun`
(`:521`), `cancelQueuedRun` (`:527`), `editQueuedRun` (`:539`), `loadEarlierHistory`
(`:545`). Settle and snooze go through the triage outbox automatically (`:595`).

The spike currently uses lower-level pieces: `createEnvironmentCommand(…, startThreadTurn)`
(`apps/tui/src/state.ts:113-121`). It should move to `createThreadEnvironmentAtoms` so that
the triage outbox and the command-history receipts come along.

Runtime layers the TUI must provide are already in `apps/tui/src/runtime.ts`. That includes
`ThreadHistoryController.layer` (imported at `:17-20`); without it `loadEarlierHistory`
quietly no-ops (`packages/client-runtime/src/state/threadCommands.ts:155-159`).

## 1. Feed presentation

**Shared** (`@t3tools/client-runtime/work-log/thread-feed`, file `packages/client-runtime/src/work-log/threadFeed.ts`):

- `buildThreadFeed(visibleTurnItems, { attempts, nodes, cache, resolve, locale })` (`:2926`) turns the projection into `ThreadFeedEntry[]`. The spike already calls this (`apps/tui/src/state.ts:93`).
- `deriveThreadFeedPresentation(feed, latestRun, expandedRunIds, expandedWorkGroupIds, activeWorkStartedAt, runlessWorkActive, cache, display, resolve, locale)` (`:2058`) inserts `run-fold`, `work-toggle`, `thinking`, and `viewed-images` rows and collapses tool steps. It caches the unchanged prefix. `display.toolCallVisibility` supports `"showAll"` and `"zen"` (`:2046-2056`).
- Row text: `workEntryRowLabel` (`:302`), `formatItemFullDetail` (`:908`), `formatItemCopyText` (`:924`), and `createWorkRowCopyCoordinator` (`:1027`; it takes `onCopyStart` and a `WorkRowTurnItemFetcher` for detail not yet loaded). Also `threadFeedRunIsUnsettled` (`:1301`) and `failedFeedRunIds` (`:1336`).
- Tool and step presentation: `work-log/presentation.ts` (`summarizeToolGroup` `:843`, `toolGroupAction` `:439`, `liveThoughtLine` `:1067`), `work-log/itemDetail.ts` (`turnItemHasDetail` `:648`, `turnItemOutputText` `:596`, `fileReadExcerpt` `:399`), and `work-log/commandLabel.ts`.
- Loading older history:
  - `threadEnvironment.loadEarlierHistory` (`state/threadCommands.ts:151`, `:545`) goes through `ThreadHistoryController` (`state/threadHistoryController.ts:40`) to the per-thread handler in `state/threads.ts:965`. It merges pages with `state/threadHistoryMerge.ts`, and `shouldShowLoadEarlierControl` (`:725`) decides whether to offer it.
  - The scroll-driven auto-load state machine is `transitionThreadHistoryAutoLoad` (`state/threadHistoryAutoLoad.ts:307`), a pure reducer.

**App-only:**

- Expansion state lives in components:
  - Nitro: `expandedGroups` and `expandedRows` as `useState` sets (`apps/mobile-nitro/src/features/thread/ThreadScreen.tsx:448-449`), toggled at `:1454-1457`.
  - Run folds use `createRunFoldExpansionController` (`apps/mobile-nitro/src/features/thread/runFoldExpansion.ts:39`). It is 145 lines, React-free, and imports only a client-runtime type and contracts. It loads a fold's deferred work through `loadEarlierHistory` with a `workAnchorId` (`ThreadScreen.tsx:426-441`).
- The call site that ties these together is a `useEffect` (`ThreadScreen.tsx:1199-1220`).
- **Web does not use the shared feed builder.** No web file imports `@t3tools/client-runtime/work-log/thread-feed`. Web builds its timeline with `deriveTimelineEntriesFromVisibleTurnItems` (`apps/web/src/session-logic.ts:591`) and `MessagesTimeline.logic.ts`. Only `apps/mobile` (`features/threads/ThreadFeed.tsx:3182`) and `apps/mobile-nitro` call `deriveThreadFeedPresentation`. Web uses the shared `transitionThreadHistoryAutoLoad` (`apps/web/src/components/chat/MessagesTimeline.tsx:12`).

**The TUI supplies:**

- Three sets (`expandedRunIds`, `expandedWorkGroupIds`, expanded rows) in its own state.
- A copy of `runFoldExpansion.ts`, or that file moved to client-runtime.
- A clipboard writer (OSC 52) for `createWorkRowCopyCoordinator`.
- A "load earlier" key that calls `loadEarlierHistory`.

The scroll auto-load reducer is optional, because a TUI can page on a key.

**Blockers:** none. Note that `work-log/embeddedScripts.ts:1` imports `@pierre/diffs/utils/getFiletypeFromFileName`, a pure helper that is already a client-runtime dependency.

## 2. Answering approvals and questions

**Shared** (`@t3tools/client-runtime/state/thread-requests`, `packages/client-runtime/src/state/threadRequests.ts`):

- `derivePendingThreadRequests` (`:494`), exposed per thread as `environmentThreadDetails.pendingRequestsAtom(ref)` (`state/threadDetail.ts:590-665`). Types: `ThreadPendingApproval` (`:55`), `ThreadPendingUserInput` (`:340`).
- Approval text: `approvalTextParts` (`:239`), `pushHooksApprovalRows` (`:299`), `fullAccessOverrideExplanation` (`:316`).
- `sendApprovalFeedback` (`:32`) and `declinePendingApprovals` (`:43`). Both take an injected `ApprovalResponder` (`:25`), so they need no framework.
- Question drafts: `seedUserInputDraftAnswers` (`:354`), `userInputDraftKey` (`:372`), `pruneResolvedUserInputDrafts` (`:384`), `onThreadRequestsResolved` (`:440`). The answer builders are in `state/pendingUserInput.ts` (`togglePendingUserInputOptionSelection` `:139`, `buildPendingUserInputAnswers` `:176`).
- Child approvals: `createChildThreadApprovalsAtom` (`:627`) returns `ChildThreadApproval { thread, title, approval }` (`:621`).
- Commands: `respondToApproval`, `respondToUserInput`, and `dismissUserInput` (`state/threadCommands.ts:457-474`).

**App-only:**

- `apps/mobile-nitro/src/state/threadRequests.ts` holds the draft atom (`:33`), the "responding" lock atom (`:38`), `respondToApproval` with the `responseCapability === "live"` guard (`:107`), `selectUserInputOption`, and `declineForSend`. It uses no React: only atoms, `appAtomRegistry`, and `runAtomCommand`.
- The `ChildThreadApprovals` component exists three times as UI (`apps/web/src/components/chat/ChildThreadApprovals.tsx`, `apps/mobile-nitro/src/features/thread/ChildThreadApprovals.tsx`, `apps/mobile/src/features/threads/ChildThreadApprovals.tsx`). Its logic is the shared atom.

**The TUI supplies:** a copy of nitro's `threadRequests.ts` with its own registry in place of `appAtomRegistry` (this is the obvious candidate to move into client-runtime), plus the rendering.

**Blockers:** none.

## 3. Starting a new thread

**Shared:**

- `startThreadTurn` (`packages/client-runtime/src/operations/commands.ts:865`) with `StartThreadTurnInput.bootstrap` (`:186-217`, `:233`). `bootstrap.createThread` (project, title, model, runtime/interaction mode, branch, worktreePath, group) and `bootstrap.prepareWorktree` (`projectCwd`, `baseBranch`, `branch`, `startFromOrigin`, `repositories`) **create the thread, prepare the worktree, and send the first turn in one command**. Web uses exactly this (`apps/web/src/components/chat/useComposerSend.ts:1610-1640`).
- `CreateThreadInput` (`:99`) is the separate `create` command.
- Projects: `createEnvironmentProjectAtoms` / `createProjectEnvironmentAtoms` (used at `apps/web/src/state/projects.ts:14-19`). Branches: `createVcsEnvironmentAtoms` (`state/vcs.ts:289`), `mergeBranchRefPages` (`state/vcsRef.ts:15`).
- Model default: `resolveUnstartedThreadModelSelection` (`state/unstartedThreadModel.ts:10`) and `resolveNewThreadModelSelection` (`@t3tools/shared/usageLimits`).
- Title seed: `deriveThreadTitleSeed` (`@t3tools/client-runtime/operations`).
- Offline outbox primitives: `resolveThreadOutboxDeliveryAction` (`state/threadOutbox.ts:26`), `threadOutboxRetryDelayMs` (`:20`), `shouldRetryThreadOutboxDelivery` (`:64`), `pendingThreadCreationShell` (`:102`), `asLaunchingThread` (`state/threadInbox.ts:44`). Temporary worktree branch names: `buildTemporaryWorktreeBranchName` (`packages/shared/src/git.ts:111`).

**App-only:**

- Web: `apps/web/src/composerDraftStore.ts` (5,121 lines, zustand with `persist` and `zustand/react/shallow`, `:96-98`) holds draft threads, their env mode, and promotion to a real thread (`subscribeDraftThreadPromotion` `:5046`). Also `useComposerSend.ts`, `BranchToolbar*.tsx`, and `useDraftEnvironmentRouting.ts`. All of it is tied to React or zustand.
- Nitro: `apps/mobile-nitro/src/state/newChat.ts` (297 lines) and `state/threadOutbox.ts` (523 lines). They use no React but import native-only modules: `../platform/native.ts` (`randomUUID`, `t3Platform`), `../ui/uikit.ts` (`alert`), `../features/notifications/pushRegistration.ts` (`armLiveActivityForLocalWork`), and attachment upload.

**The TUI supplies:** a small "new thread" form state (environment, project, model, run mode, local or worktree, base branch). Its submit calls `startTurn` with `bootstrap`, plus `crypto.randomUUID` for ids. An outbox for sends while disconnected is optional. The map says the TUI is mostly used locally, so it can be deferred.

**Blockers:** none for the direct path. Reusing nitro's outbox would mean extracting it past the native imports.

## 4. Model picker and run/plan mode

**Shared:**

- Commands: `setModelSelection` (`threadCommands.ts:400`), `setRuntimeMode` (`:421`), `setInteractionMode` (`:427`). New threads pass `runtimeMode`/`interactionMode`/`modelSelection` on `startTurn`.
- Search: `scoreModelPickerSearch` and `rankModelPickerSearch` (`packages/client-runtime/src/modelSearch.ts:63`, `:105`).
- Effort and other traits: `modelTraits.ts` (`getTraitSelectChange` `:88`, `buildTraitsTriggerDisplay` `:110`, `selectableProviderOptionChoices` `:64`).
- Grouping and names: `providerSubProviders.groupModelsBySubProvider`, `resolveModelShortName` (`providerClients.ts:85`), `resolveProviderInstanceDisplayName` (`state/providerInstanceDisplay.ts:17`).
- Option descriptors: `getProviderOptionDescriptors`, `resolveSelectableModel` (`@t3tools/shared/model`).
- Managed-policy text: `managedRuntimeModeDenial` and `providerRuntimeModeLimitMessage` (`contractLabels.ts:117`, `:129`).

**App-only:**

- Nitro `features/modelPicker/modelOptions.ts` (239 lines, React-free): `buildModelOptions` (`:74`), `groupByProvider` (`:159`), `withOption` (`:183`), `isModelSelectionUnavailable` (`:198`).
- Web `components/chat/runtimeModeConfig.ts` holds the run-mode table (`:20`) and the compatibility helpers `resolveCompatibleRuntimeMode` (`:50`) and `draftSupportedRuntimeModes` (`:65`). It imports `gt-react` and `lucide-react` icons (`:10-18`), so it cannot be imported from a terminal.
- Proposed-plan helpers: web `apps/web/src/proposedPlan.ts` (imports `gt-react`). Nitro uses the shared `@t3tools/shared/proposedPlanText` (`apps/mobile-nitro/src/features/thread/Timeline.tsx:65`). "Implement plan" is `startTurn` with `sourceProposedPlan` (`operations/commands.ts:234`).

**The TUI supplies:** a copy of nitro's `buildModelOptions`, or that function moved to client-runtime. It also needs a plain run-mode table without icons; moving the logic half of `runtimeModeConfig.ts` (`:50-152`) into client-runtime would serve all three clients.

**Blockers:** only the `gt-react`/`lucide-react` imports in web's run-mode table.

## 5. Working several threads at once

**Shared:**

- Status: `resolveThreadListStatus` and `resolveThreadListRowStatus`, `hasUnseenCompletion` (`state/threadStatus.ts:52`, `:88`, `:38`).
- Inbox: `isThreadWorking` (`state/threadInbox.ts:23`), `inboxActiveOrder` (`:95`), `sortInboxThreadsByReturn` (`:123`), `createInboxReturnTracker` (`:202`).
- Settled and snooze: `effectiveSnoozed` (`state/threadSettled.ts:158`), `canSnooze` (`:132`), `resolveSnoozePresets` (`:369`), `snoozeWakeLabel` (`:426`).
- Ordered list: `getThreadListV2OrderedSection({ threads, section, pendingOrder, now, delegatedUnderParent, … })` (`state/threadListV2.ts:316`), which nitro uses (`features/home/threadListActions.ts:5`). Also `buildThreadListV2Items` (`:816`), plus `partitionThreadList` and `deriveThreadListShelves` (`state/threadList.ts:216`, `:373`; web Sidebar imports these at `apps/web/src/components/Sidebar.tsx:42-50`).
- Groups: `threadGroups`, `threadGroupRows`, `groupDifferences` (`state/threadGroups.ts:13`, `:157`, `:123`) and the `setGroup` command.
- Triage outbox: `createThreadTriageOutbox` (`state/threadTriageOutbox.ts:70`), already wired inside `createThreadEnvironmentAtoms` (`threadCommands.ts:595`). Its store, `ThreadTriageOutboxStore`, is a `Context.Reference` **with an in-memory default** (`platform/threadTriageOutboxStore.ts:90-99`). Web swaps in a localStorage store (`apps/web/src/connection/threadTriageOutboxStore.ts`).
- Linked and child threads:
  - `childThreadInputsAtom` and `isShownUnderParent` (`state/threadShell.ts:677`, `:71`).
  - `deriveThreadRelationshipGraph` (`state/threadRelationships.ts:81`).
  - `deriveThreadTurnSubagents` and the subagent stop targets (`state/threadSubagents.ts:51`, `:194`).
  - `linkedThread.ts` (`followLinkedThread` `:289`, `resolveLinkedThreadOpen` `:54`; Effect streams, no React).
- Visits and unread: `createThreadVisitTracker` (`state/threadVisits.ts:60`) and the `visit`/`markUnread` commands.
- Status change text: `nextThreadAnnouncement` (`state/threadActivityAnnouncement.ts:105`), a pure reducer that web's `ThreadActivityAnnouncer.tsx` uses.

**App-only:**

- `advanceToNextThread` / `settleAndAdvance`. `apps/web/src/advanceToNextThread.ts` (18 lines) and `apps/web/src/settleAndAdvance.ts` (38 lines) are only module-level registries. The logic sits in `Sidebar.tsx`:
  - `planForwardNavigation` (`:1734-1776`) snapshots the ordered keys after the current one, minus settled, snoozed, and co-parking keys. Its returned function re-checks each candidate with `effectiveSnoozed` and then navigates. With no candidate left it starts a new thread in the same project.
  - `attemptSettle` (`:1778`) settles, then calls the plan, or stays on the thread when the settle fails.
  - The sidebar registers both through `useEffect` (`:1821`, `:1828`).

  Because the ordering comes from the sidebar's refs (`orderedThreadKeysRef` and others), the feature only works while the sidebar is mounted ("False means no sidebar is mounted", `settleAndAdvance.ts:14`).
- Notification coordinator: `apps/web/src/components/ThreadNotificationCoordinator.tsx` (543 lines). It is not a React component; it is `startThreadNotifications(registry, router)` (`:78`), started from `apps/web/src/appInit.tsx:326`. It is still tied to the browser and web app throughout:
  - TanStack `router` for the active thread and navigation (`:138`, `:249`, `:528`)
  - `document.visibilityState`/`hasFocus` (`:216`, `:261`)
  - `new Notification` (`:269`) and `window.desktopBridge` (`:283`, `:463`)
  - `toastManager` (`:224`), `lucide-react` icons (`:16-21`)
  - the zustand `useUiStateStore` for project scope (`:497`, `:503`)

  Its pure parts are the gate in `ThreadNotificationCoordinator.logic.ts` (133 lines; `createThreadNotificationGate` `:39`, `isSnoozedForNotification` `:28`; imports only client-runtime) and `backgroundThreadAnnouncement.ts` (121 lines, but it imports `gt-react` at `:7`). Mobile does not use it; nitro relies on server push.

**The TUI supplies:**

1. "Next thread", rebuilt as a plain function over `getThreadListV2OrderedSection` and `effectiveSnoozed`, plus the TUI's own selected thread (about 40 lines, modelled on `Sidebar.tsx:1734-1776`).
2. A terminal notifier that subscribes to `environmentThreadShells` per environment, reuses `createThreadNotificationGate` (copied, or moved to client-runtime), and emits a bell or OSC 9/777 instead of `Notification`/toasts.
3. Optionally, a file-backed `ThreadTriageOutboxStore` (`makeThreadTriageOutboxStore(update, changes)`, `platform/threadTriageOutboxStore.ts:57`). Without it, a settle made offline is lost when the TUI exits.

**Blockers:** the settle-and-advance logic and the notification coordinator cannot be reused as they are. Both have to be rewritten, but their inputs are all shared.

## 6. Message queue and steering

**Shared:**

- `resolveComposerDispatchMode({ running, alternateModifier, activeTurnDefault, canSteer })` (`state/composerDispatch.ts:9`). Also `compactionBlocksSteering` (`:24`), `alternateComposerDispatchAction` (`:48`), and `composerRunsDraftLocally` (`:59`, for `/clear`, `/feedback`, side-chat).
- Queue state: `threadCanSteer` (`state/threadWorkflows.ts:130`), `getUserQueuedThreadRuns` (`:171`), `deriveThreadQueueWorkflowState` (`:189`), `runStopRequested` (`:119`).
- `queuedRunEdit.ts`:
  - `makeQueuedRunsAtom` (`:31`), `resolveQueuedEditExit`, and `queuedRunEditBlockedReason` (`:71`).
  - `makeQueuedRunEditStore({ registry, label })` (`:96`) owns one watcher per edit and the save lifecycle. It works on a registry, with no React.
- Commands: `startTurn` with `dispatchMode: "auto" | "queue" | "steer" | "restart"` (`operations/commands.ts:235`), `promoteQueuedRun`, `cancelQueuedRun`, `editQueuedRun`, `resumeThreadQueue`, `interruptTurn`.

**App-only:**

- The send function: nitro `state/threads.ts:295-380` (picks the dispatch mode from `readPreferences().followUpBehavior`, handles compact-before-send, then calls `startTurn`). Web uses `useComposerSend.ts` and `ChatComposer.tsx:2709-2907`.
- Nitro `state/threadRun.ts` (250 lines) has `stopThread`, `resumeQueue`, `sendQueuedRunNow`, `removeQueuedRun`, and `begin/save/endQueuedRunEdit` around `makeQueuedRunEditStore` (`:160`). Only `useThreadRunControls`, `useQueuedRunEdit`, and `useQueuedRunEditSaving` (`:56`, `:173`, `:177`) are hooks; the rest is plain.
- Web keeps queued-edit drafts in `composerDraftStore.ts` (`queuedRunEditDraftId` `:1695`) and `useQueuedRunEdit.ts`.

**The TUI supplies:** a send function like nitro's (`state/threads.ts:295-380`) and a `followUpBehavior` setting. It can use nitro's `threadRun.ts` with the three hooks swapped for `atomView.get` reads.

**Blockers:** none.

## Things that could change the map

1. **Web is not the reference for the feed.** Web builds its timeline separately (`session-logic.ts`), so the shared feed's behaviour matches mobile, not web. A TUI built on the shared feed will look like the mobile apps. Any web-only feed polish would not carry over.
2. **Nitro's `state/*` modules are a ready template.** `threadRequests.ts`, `threadRun.ts`, `modelOptions.ts`, and `runFoldExpansion.ts` are React-free and use the same atom/registry pattern as the TUI. One extraction ticket could move them, with the run-mode logic from web's `runtimeModeConfig.ts` and the notification gate, into client-runtime. That would benefit all clients, and it is a more pitchable upstream change than a fifth client. Copying is the fork-only alternative.
3. **Settle-and-advance and notifications have to be rewritten**, but they are small and their inputs are shared. Each is worth a ticket in the multi-thread work.
4. **The spike should switch to `createThreadEnvironmentAtoms`** to get the triage outbox, the command-history receipts, and every command above for free. Today it builds `startTurn`/`interruptTurn` by hand (`apps/tui/src/state.ts:113-121`).
5. **The new-thread outbox is optional for a local-first TUI.** `startTurn` with `bootstrap` creates the thread and starts the turn in one command.

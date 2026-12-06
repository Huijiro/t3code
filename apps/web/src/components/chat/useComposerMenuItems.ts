import { useGT, useMessages } from "gt-react";
import { threadPullRequestKeyOf } from "@t3tools/client-runtime/thread-pull-requests";
import {
  matchComposerEnvironmentItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
} from "@t3tools/client-runtime/composerThreadItems";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import type {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RepoReferenceSearchInput,
  ServerProvider,
  ThreadId,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  composerPullRequestsFromLinks,
  filterComposerPullRequestMatches,
  withLinkedComposerPullRequestsFirst,
} from "@t3tools/shared/composerPullRequestMatches";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";

import type { ComposerTrigger } from "../../composer-logic";
import type { DraftId } from "../../composerDraftStore";
import { basenameOfPath } from "../../pierre-icons";
import {
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
} from "@t3tools/client-runtime/providerSkills";
import { searchProviderSkills } from "../../providerSkillSearch";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { useEnvironmentIdentities, useEnvironmentMachines } from "~/state/environments";
import { offersLinkedEnvironmentsAtom } from "~/state/peerLinks";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useComposerPathSearch, useDebouncedValue, useThreadSearch } from "~/state/queries";
import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { matchComposerModelItems } from "./composerModelMentions";
import type { ModelEsque } from "./providerIconUtils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";

const COMPOSER_HASH_REFERENCE_RESULT_LIMIT = 12;

// An issue and a pull request can share a number.
const repoReferenceKeyOf = (
  entry: Parameters<typeof threadPullRequestKeyOf>[0] & { readonly kind: string },
) => `${entry.kind}:${threadPullRequestKeyOf(entry)}`;

/** Builds the @, /, $ and # suggestion lists, running the searches each trigger needs. */
export function useComposerMenuItems({
  composerTrigger,
  environmentId,
  linkedEnvironments,
  gitCwd,
  activeThreadId,
  pullRequestProjectId,
  pullRequestRepository,
  threadPullRequests,
  sideChatAvailable,
  sideChatDisabledReason,
  freshSessionAvailable,
  compactSlashCommandAvailable,
  selectedProvider,
  selectedProviderSkills,
  selectedProviderSlashCommands,
  showSkillsInSlashMenu,
  workspaceSkillsScanning,
  questionAttachmentTarget,
  modelMentions,
}: {
  readonly composerTrigger: ComposerTrigger | null;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly gitCwd: string | null;
  readonly activeThreadId: ThreadId | null;
  readonly pullRequestProjectId: ProjectId | null;
  readonly pullRequestRepository: string | null;
  readonly threadPullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly sideChatAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
  readonly freshSessionAvailable: boolean;
  readonly compactSlashCommandAvailable: boolean;
  readonly selectedProvider: ProviderDriverKind;
  readonly selectedProviderSkills: ServerProvider["skills"];
  readonly selectedProviderSlashCommands: ServerProvider["slashCommands"];
  readonly showSkillsInSlashMenu: boolean;
  readonly workspaceSkillsScanning: boolean;
  readonly questionAttachmentTarget: DraftId | null;
  readonly modelMentions: {
    readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
    readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  };
}) {
  const gt = useGT();
  const messages = useMessages();
  // Thread mentions rank by recency as of when the composer mounted.
  const [now] = useState(() => Date.now());
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const pathTriggerQuery = composerTrigger?.kind === "path" ? composerTrigger.query : "";
  const hashReferenceTriggerQuery =
    composerTrigger?.kind === "hash-reference" ? composerTrigger.query : "";
  const hashReferenceTextQuery =
    composerTriggerKind === "hash-reference" &&
    hashReferenceTriggerQuery.length > 0 &&
    !/^\d+$/u.test(hashReferenceTriggerQuery)
      ? hashReferenceTriggerQuery
      : null;
  const debouncedHashReferenceTextQuery = useDebouncedValue(hashReferenceTextQuery, 180);
  const settledHashReferenceTextQuery =
    hashReferenceTextQuery === debouncedHashReferenceTextQuery ? hashReferenceTextQuery : null;
  const isPathTrigger = composerTriggerKind === "path";
  const environmentThreadShells = useVisibleThreadShells(isPathTrigger);
  const projects = useProjects();
  // Mounts older settled threads matching the mention, here and on linked machines, which shells
  // may leave out.
  useThreadSearch(
    isPathTrigger ? [environmentId, ...linkedEnvironments.keys()] : [],
    pathTriggerQuery,
    { titlesOnly: true },
  );
  // The user's machines feed `@` machine matches; the catalog summary is cheap and stable.
  const environmentIdentities = useEnvironmentIdentities();
  const environmentMachines = useEnvironmentMachines();
  const offersMachines = useAtomValue(offersLinkedEnvironmentsAtom(environmentId));
  const mentionableEnvironments = environmentIdentities.map((identity) => ({
    ...identity,
    machine: environmentMachines.get(identity.environmentId) ?? ("server" as const),
  }));
  const workspaceEntries = useComposerPathSearch(
    {
      environmentId,
      cwd: isPathTrigger ? gitCwd : null,
      query: isPathTrigger ? pathTriggerQuery : null,
    },
    messages,
  );

  const hashReferenceNumber = (() => {
    if (composerTrigger?.kind !== "hash-reference" || composerTrigger.query.length === 0) {
      return null;
    }
    const number = Number(composerTrigger.query);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  })();
  const debouncedHashReferenceNumber = useDebouncedValue(hashReferenceNumber, 180);
  const settledHashReferenceNumber =
    hashReferenceNumber === debouncedHashReferenceNumber ? hashReferenceNumber : null;

  const hashReferenceSearchInput: RepoReferenceSearchInput | null =
    composerTriggerKind !== "hash-reference" ||
    pullRequestProjectId === null ||
    pullRequestRepository === null ||
    (hashReferenceTextQuery !== null && settledHashReferenceTextQuery === null) ||
    (hashReferenceNumber !== null && settledHashReferenceNumber === null)
      ? null
      : {
          projectId: pullRequestProjectId,
          repository: pullRequestRepository,
          limit: COMPOSER_HASH_REFERENCE_RESULT_LIMIT,
          ...(settledHashReferenceTextQuery !== null
            ? { query: settledHashReferenceTextQuery }
            : settledHashReferenceNumber !== null
              ? { query: String(settledHashReferenceNumber) }
              : {}),
        };
  const hashReferenceLookup = useEnvironmentQuery(
    hashReferenceSearchInput === null
      ? null
      : pullRequestEnvironment.searchReferences({
          environmentId,
          input: hashReferenceSearchInput,
        }),
  );

  const linkedPullRequests =
    pullRequestProjectId === null
      ? []
      : composerPullRequestsFromLinks(threadPullRequests ?? [], pullRequestProjectId).map(
          (entry) => ({ ...entry, kind: "pull-request" as const }),
        );

  const items = ((): ComposerCommandItem[] => {
    if (!composerTrigger) return [];
    if (composerTrigger.kind === "path") {
      return [
        ...matchComposerThreadItems(
          {
            shells: environmentThreadShells,
            environmentId,
            linkedEnvironments,
            excludeThreadId: activeThreadId,
            query: composerTrigger.query,
            now,
          },
          messages,
        ),
        // An answer to an agent's question carries thread links, not machines.
        ...(questionAttachmentTarget === null && offersMachines
          ? matchComposerEnvironmentItems(
              {
                environments: mentionableEnvironments,
                linkedEnvironments,
                environmentId,
                query: composerTrigger.query,
              },
              messages,
            )
          : []),
        ...matchComposerModelItems({
          instanceEntries: modelMentions.instanceEntries,
          modelOptionsByInstance: modelMentions.modelOptionsByInstance,
          query: composerTrigger.query,
        }),
        ...matchComposerProjectItems({
          projects,
          environmentId,
          query: composerTrigger.query,
        }).map((item) => ({
          ...item,
          pathKind: "directory" as const,
          searchTarget: { environmentId, cwd: gitCwd, query: composerTrigger.query.trim() },
        })),
        ...workspaceEntries.entries.map((entry) => ({
          id: `path:${entry.kind}:${entry.path}`,
          type: "path" as const,
          path: entry.path,
          pathKind: entry.kind,
          searchTarget: workspaceEntries.searchedTarget,
          label: basenameOfPath(entry.path).normalize("NFC"),
          description: entry.path
            .slice(0, Math.max(0, entry.path.lastIndexOf("/")))
            .normalize("NFC"),
        })),
      ];
    }
    if (composerTrigger.kind === "slash-command") {
      const builtInSlashCommandItems = [
        {
          id: "slash:model",
          type: "slash-command",
          command: "model",
          label: "/model",
          description: gt`Switch response model for this thread`,
        },
        ...(sideChatAvailable
          ? ([
              {
                id: "slash:side",
                type: "slash-command",
                command: "side",
                label: "/side",
                description: sideChatDisabledReason ?? gt`Ask a side question in a new side chat`,
              },
              {
                id: "slash:btw",
                type: "slash-command",
                command: "btw",
                label: "/btw",
                description: sideChatDisabledReason ?? gt`Same as /side`,
              },
            ] as const)
          : []),
        ...(freshSessionAvailable
          ? ([
              {
                id: "slash:clear",
                type: "slash-command",
                command: "clear",
                label: "/clear",
                description: gt`Start a fresh session; earlier messages stay visible`,
              },
            ] as const)
          : []),
      ] satisfies ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>>;
      const slashMenuSkills = getProviderSkillsForSlashMenu(
        selectedProviderSkills,
        showSkillsInSlashMenu,
      );
      const providerSlashCommandItems = getProviderSlashCommandsForSlashMenu(
        selectedProviderSlashCommands,
        selectedProviderSkills,
      ).map((command) => ({
        id: `provider-slash-command:${selectedProvider}:${command.name}`,
        type: "provider-slash-command" as const,
        provider: selectedProvider,
        command,
        label: `/${command.name}`,
        description: command.description ?? command.input?.hint ?? gt`Run provider command`,
      }));
      const query = composerTrigger.query.trim().toLowerCase();
      const skillItems = slashMenuSkills.map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: `/skill:${skill.name}`,
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? gt`${{ scope: skill.scope }} skill` : ""),
      }));
      // T3's `/clear` replaces the provider's, which would clear a session T3 still treats as live.
      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter(
        (item) =>
          (item.command.name !== "compact" || compactSlashCommandAvailable) &&
          (item.command.name !== "clear" || !freshSessionAvailable),
      );
      const slashCommandItems = slashCommandItemsForPromptPosition(
        [...builtInSlashCommandItems, ...visibleProviderSlashCommandItems, ...skillItems],
        composerTrigger.rangeStart === 0,
      );
      return searchSlashCommandItems(slashCommandItems, query);
    }
    if (composerTrigger.kind === "skill") {
      return searchProviderSkills(selectedProviderSkills, composerTrigger.query).map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: formatProviderSkillDisplayName(skill),
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? gt`${{ scope: skill.scope }} skill` : gt`Run provider skill`),
      }));
    }
    if (
      composerTrigger.kind === "hash-reference" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null
    ) {
      const entries = hashReferenceLookup.data?.entries ?? [];
      const matches = /^\d*$/u.test(composerTrigger.query)
        ? filterComposerPullRequestMatches({
            keyOf: repoReferenceKeyOf,
            entries,
            linked: linkedPullRequests,
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            query: composerTrigger.query,
            limit: COMPOSER_HASH_REFERENCE_RESULT_LIMIT,
          })
        : withLinkedComposerPullRequestsFirst({
            keyOf: repoReferenceKeyOf,
            matches: entries,
            linked: linkedPullRequests,
            query: composerTrigger.query,
            limit: COMPOSER_HASH_REFERENCE_RESULT_LIMIT,
          });
      return matches.flatMap((entry): ComposerCommandItem[] => {
        const label = `#${entry.number}`;
        const description =
          entry.repository.trim().toLowerCase() === pullRequestRepository.trim().toLowerCase()
            ? entry.title
            : `${entry.repository} · ${entry.title}`;
        if (entry.kind === "pull-request") {
          return [
            {
              id: `pull-request:${entry.projectId}:${threadPullRequestKeyOf(entry)}`,
              type: "pull-request",
              pullRequest: {
                number: entry.number,
                title: entry.title,
                url: entry.url,
                headBranch: entry.headBranch,
                baseBranch: entry.baseBranch,
                state: entry.state,
                isDraft: entry.isDraft,
              },
              label,
              description,
            },
          ];
        }
        if (entry.kind === "issue") {
          return [
            {
              id: `issue:${entry.projectId}:${threadPullRequestKeyOf(entry)}`,
              type: "issue",
              issue: {
                number: entry.number,
                title: entry.title,
                url: entry.url,
                state: entry.state,
              },
              label,
              description,
            },
          ];
        }
        return [
          {
            id: `discussion:${entry.projectId}:${threadPullRequestKeyOf(entry)}`,
            type: "discussion",
            discussion: {
              number: entry.number,
              title: entry.title,
              url: entry.url,
              state: entry.state,
              ...(entry.category === undefined ? {} : { category: entry.category }),
            },
            label,
            description,
          },
        ];
      });
    }
    return [];
  })();
  const isLoading =
    (composerTriggerKind === "path" && workspaceEntries.isPending) ||
    ((composerTriggerKind === "skill" || composerTriggerKind === "slash-command") &&
      workspaceSkillsScanning) ||
    (composerTriggerKind === "hash-reference" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null &&
      (hashReferenceLookup.isPending ||
        hashReferenceTextQuery !== debouncedHashReferenceTextQuery ||
        hashReferenceNumber !== debouncedHashReferenceNumber));
  const emptyState = (() => {
    if (composerTriggerKind === "skill") {
      return gt`No skills found. Try / to browse provider commands.`;
    }
    if (composerTriggerKind === "hash-reference") {
      if (pullRequestProjectId === null || pullRequestRepository === null) {
        return gt`References are not available for this project.`;
      }
      if (
        hashReferenceLookup.error !== null ||
        (hashReferenceLookup.data?.errors.length ?? 0) > 0
      ) {
        return gt`References could not be read for this project.`;
      }
      return composerTrigger?.query
        ? gt`No reference matches ${{ query: composerTrigger.query }}.`
        : gt`No references found in this repository.`;
    }
    return composerTriggerKind === "path"
      ? gt`No matching files or folders.`
      : gt`No matching command.`;
  })();

  return { items, isLoading, emptyState };
}

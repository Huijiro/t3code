import { threadPullRequestKeyOf } from "@t3tools/client-runtime/thread-pull-requests";
import type {
  EnvironmentId,
  ProjectId,
  RepoReferenceEntry,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  composerPullRequestsFromLinks,
  filterComposerPullRequestMatches,
  withLinkedComposerPullRequestsFirst,
} from "@t3tools/shared/composerPullRequestMatches";

import { composerPullRequests } from "./pull-requests";
import { useEnvironmentQuery } from "./query";
import { useDebouncedValue } from "./queries";

// An issue and a pull request can share a number.
const repoReferenceKeyOf = (
  entry: Parameters<typeof threadPullRequestKeyOf>[0] & { readonly kind: string },
) => `${entry.kind}:${threadPullRequestKeyOf(entry)}`;

export function useComposerHashReferenceSearch(input: {
  environmentId: EnvironmentId | null;
  projectId: ProjectId | null;
  repository: string | null;
  threadPullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  query: string | null;
}) {
  const query = useDebouncedValue(input.query, 180);
  const linked =
    input.projectId === null
      ? []
      : composerPullRequestsFromLinks(input.threadPullRequests ?? [], input.projectId).map(
          (entry) => ({ ...entry, kind: "pull-request" as const }),
        );
  const ready =
    query === input.query &&
    query !== null &&
    input.environmentId !== null &&
    input.projectId !== null &&
    input.repository !== null;
  const search = useEnvironmentQuery(
    ready
      ? composerPullRequests.searchReferences({
          environmentId: input.environmentId!,
          input: {
            projectId: input.projectId!,
            repository: input.repository!,
            limit: 20,
            ...(query.length > 0 ? { query } : {}),
          },
        })
      : null,
  );

  const entries = (() => {
    if (input.query === null || input.projectId === null || input.repository === null) return [];
    const found: ReadonlyArray<RepoReferenceEntry> = ready ? (search.data?.entries ?? []) : [];
    if (/^\d*$/u.test(input.query)) {
      return filterComposerPullRequestMatches({
        keyOf: repoReferenceKeyOf,
        entries: found,
        linked,
        projectId: input.projectId,
        repository: input.repository,
        query: input.query,
        limit: 20,
      });
    }
    return withLinkedComposerPullRequestsFirst({
      keyOf: repoReferenceKeyOf,
      matches: found,
      linked,
      query: input.query,
      limit: 20,
    });
  })();

  return {
    entries,
    isPending: input.query !== null && (query !== input.query || search.isPending),
    error: search.error ?? search.data?.errors[0]?.message ?? null,
  };
}

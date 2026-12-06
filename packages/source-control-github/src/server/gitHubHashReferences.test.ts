import { describe, expect, it } from "vite-plus/test";

import {
  DISCUSSION_TEXT_SEARCH_PAGE_SIZE,
  decodeDiscussionListBody,
  decodeDiscussionListPage,
  decodeIssueDetailBody,
  decodeIssueSearchBody,
  hashReferenceSearchPaths,
} from "./gitHubHashReferences.ts";

describe("hashReferenceSearchPaths", () => {
  it("builds issue search and paginated discussion paths for a text query", () => {
    expect(hashReferenceSearchPaths({ repository: "acme/web", query: "login", limit: 12 })).toEqual(
      {
        owner: "acme",
        name: "web",
        number: null,
        issueSearchPath:
          "search/issues?q=is%3Aissue%20repo%3Aacme%2Fweb%20%22login%22%20sort%3Aupdated-desc&per_page=12",
        discussionListPath: `repos/acme/web/discussions?per_page=${DISCUSSION_TEXT_SEARCH_PAGE_SIZE}&page=1&sort=updated`,
        discussionListPerPage: DISCUSSION_TEXT_SEARCH_PAGE_SIZE,
        paginateDiscussions: true,
        issueDetailPath: null,
        discussionDetailPath: null,
      },
    );
  });
});

describe("decode hash reference bodies", () => {
  it("drops pull requests from issue search and issue detail", () => {
    expect(
      decodeIssueSearchBody(
        JSON.stringify({
          items: [
            {
              number: 7,
              title: "Fix login",
              html_url: "https://github.com/acme/web/issues/7",
              state: "open",
              updated_at: "2026-01-01T00:00:00Z",
            },
            {
              number: 8,
              title: "Ship login",
              html_url: "https://github.com/acme/web/pull/8",
              state: "open",
              updated_at: "2026-01-02T00:00:00Z",
              pull_request: {},
            },
          ],
        }),
      ),
    ).toEqual([
      {
        kind: "issue",
        number: 7,
        title: "Fix login",
        url: "https://github.com/acme/web/issues/7",
        state: "open",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ]);
    expect(
      decodeIssueDetailBody(
        JSON.stringify({
          number: 8,
          title: "Ship login",
          html_url: "https://github.com/acme/web/pull/8",
          state: "open",
          updated_at: "2026-01-02T00:00:00Z",
          pull_request: {},
        }),
      ),
    ).toBeNull();
  });

  it("filters discussion list rows by query words and reports the raw page size", () => {
    const body = JSON.stringify([
      {
        number: 9,
        title: "RFC: dark mode",
        html_url: "https://github.com/acme/web/discussions/9",
        updated_at: "2026-01-03T00:00:00Z",
        category: { name: "Ideas" },
      },
      {
        number: 10,
        title: "Welcome",
        html_url: "https://github.com/acme/web/discussions/10",
        updated_at: "2026-01-04T00:00:00Z",
      },
    ]);
    expect(decodeDiscussionListPage(body, "dark")).toEqual({
      rawCount: 2,
      items: [
        {
          kind: "discussion",
          number: 9,
          title: "RFC: dark mode",
          url: "https://github.com/acme/web/discussions/9",
          state: "open",
          updatedAt: "2026-01-03T00:00:00Z",
          category: "Ideas",
        },
      ],
    });
    expect(decodeDiscussionListBody(body, "dark")).toEqual([
      {
        kind: "discussion",
        number: 9,
        title: "RFC: dark mode",
        url: "https://github.com/acme/web/discussions/9",
        state: "open",
        updatedAt: "2026-01-03T00:00:00Z",
        category: "Ideas",
      },
    ]);
  });
});

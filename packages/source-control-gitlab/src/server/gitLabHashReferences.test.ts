import { describe, expect, it } from "vite-plus/test";

import { decodeIssueListBody, hashReferenceSearchPaths } from "./gitLabHashReferences.ts";

describe("hashReferenceSearchPaths", () => {
  it("URL-encodes search text so it cannot add a parameter of its own", () => {
    expect(
      hashReferenceSearchPaths({
        repository: "acme/web",
        query: '-a&per_page=1 "b"',
        limit: 10,
      })?.issueListPath,
    ).toContain("search=-a%26per_page%3D1%20%22b%22");
  });
});

describe("decode issue bodies", () => {
  it("maps opened and closed issues from a list", () => {
    expect(
      decodeIssueListBody(
        JSON.stringify([
          {
            iid: 7,
            title: "Fix login",
            web_url: "https://gitlab.com/acme/web/-/issues/7",
            state: "opened",
            updated_at: "2026-01-01T00:00:00Z",
          },
          {
            iid: 8,
            title: "Closed bug",
            web_url: "https://gitlab.com/acme/web/-/issues/8",
            state: "closed",
            updated_at: "2026-01-02T00:00:00Z",
          },
          { iid: "bad", title: "skip" },
        ]),
      ),
    ).toEqual([
      {
        kind: "issue",
        number: 7,
        title: "Fix login",
        url: "https://gitlab.com/acme/web/-/issues/7",
        state: "open",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        kind: "issue",
        number: 8,
        title: "Closed bug",
        url: "https://gitlab.com/acme/web/-/issues/8",
        state: "closed",
        updatedAt: "2026-01-02T00:00:00Z",
      },
    ]);
  });
});

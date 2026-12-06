import { describe, expect, it } from "vite-plus/test";

import { decodeDiscussionListPage, discussionSearchPlan } from "./gitHubDiscussions.ts";

describe("discussionSearchPlan", () => {
  it("pages a text query and looks a number up directly", () => {
    expect(discussionSearchPlan({ repository: "acme/web", query: "login", limit: 12 })).toEqual({
      owner: "acme",
      name: "web",
      detailPath: null,
      perPage: 100,
      maxPages: 5,
    });
    expect(discussionSearchPlan({ repository: "acme/web", query: "9", limit: 12 })).toMatchObject({
      detailPath: "repos/acme/web/discussions/9",
    });
  });
});

describe("decodeDiscussionListPage", () => {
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
          number: 9,
          title: "RFC: dark mode",
          url: "https://github.com/acme/web/discussions/9",
          state: "open",
          updatedAt: "2026-01-03T00:00:00Z",
          category: "Ideas",
        },
      ],
    });
  });
});

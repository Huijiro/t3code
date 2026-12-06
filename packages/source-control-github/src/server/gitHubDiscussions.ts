import type { ProviderDiscussion } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const SEARCH_REPOSITORY = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

const RestDiscussion = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  html_url: Schema.String,
  updated_at: Schema.String,
  category: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
    }),
  ),
  state_reason: Schema.optional(Schema.NullOr(Schema.String)),
});

const decodeDiscussionList = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(RestDiscussion)),
);
const decodeDiscussionDetail = Schema.decodeUnknownOption(Schema.fromJsonString(RestDiscussion));

function toDiscussion(item: typeof RestDiscussion.Type): ProviderDiscussion | null {
  if (!Number.isSafeInteger(item.number) || item.number <= 0) return null;
  const category = item.category?.name;
  return {
    number: item.number,
    title: item.title,
    url: item.html_url,
    state: item.state_reason == null ? "open" : "closed",
    updatedAt: item.updated_at,
    ...(category ? { category } : {}),
  };
}

/** Cap text-query discussion scans so a huge repo cannot fan out unbounded REST pages. */
const DISCUSSION_TEXT_SEARCH_MAX_PAGES = 5;
const DISCUSSION_TEXT_SEARCH_PAGE_SIZE = 100;

export function discussionListPath(input: {
  readonly owner: string;
  readonly name: string;
  readonly perPage: number;
  readonly page: number;
}): string {
  return `repos/${input.owner}/${input.name}/discussions?per_page=${input.perPage}&page=${input.page}&sort=updated`;
}

export function discussionSearchPlan(input: {
  readonly repository: string;
  readonly query?: string | undefined;
  readonly limit: number;
}): {
  readonly owner: string;
  readonly name: string;
  readonly detailPath: string | null;
  readonly perPage: number;
  readonly maxPages: number;
} | null {
  if (!SEARCH_REPOSITORY.test(input.repository.trim())) return null;
  const [owner = "", name = ""] = input.repository.trim().split("/");
  const query = input.query?.trim() ?? "";
  const number =
    query.length > 0 && /^\d+$/u.test(query) && Number.isSafeInteger(Number(query))
      ? Number(query)
      : null;
  // The REST API has no discussion search, so text pages at 100 and filters here; recent
  // (empty) queries stay limit-sized.
  const paginate = number === null && query.length > 0;
  return {
    owner,
    name,
    detailPath: number === null ? null : `repos/${owner}/${name}/discussions/${number}`,
    perPage: paginate ? DISCUSSION_TEXT_SEARCH_PAGE_SIZE : Math.max(1, Math.min(50, input.limit)),
    maxPages: paginate ? DISCUSSION_TEXT_SEARCH_MAX_PAGES : 1,
  };
}

export function decodeDiscussionListPage(
  body: string,
  query: string,
): {
  readonly items: ReadonlyArray<ProviderDiscussion>;
  readonly rawCount: number;
} {
  return Option.match(decodeDiscussionList(body), {
    onNone: () => ({ items: [], rawCount: 0 }),
    onSome: (items) => {
      const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
      return {
        rawCount: items.length,
        items: items.flatMap((item) => {
          const discussion = toDiscussion(item);
          if (discussion === null) return [];
          if (words.length === 0) return [discussion];
          const text = `#${discussion.number} ${discussion.title}`.toLowerCase();
          return words.every((word) => text.includes(word)) ? [discussion] : [];
        }),
      };
    },
  });
}

export function decodeDiscussionDetailBody(body: string): ProviderDiscussion | null {
  return Option.match(decodeDiscussionDetail(body), {
    onNone: () => null,
    onSome: toDiscussion,
  });
}

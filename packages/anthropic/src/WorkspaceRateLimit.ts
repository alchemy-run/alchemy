import * as organizations from "@distilled.cloud/anthropic/organizations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";

/** The organization has no rate limit for the model or group the props name. */
export class WorkspaceRateLimitNotFound extends Data.TaggedError(
  "Anthropic.WorkspaceRateLimitNotFound",
)<{
  readonly message: string;
}> {}

/** The ceilings a workspace can be held to. Which apply depends on the group. */
export interface WorkspaceRateLimitValues {
  /** Requests per minute. */
  requestsPerMinute?: number;
  /** Input tokens per minute. */
  inputTokensPerMinute?: number;
  /** Input tokens per minute, cached tokens not counted. */
  inputTokensPerMinuteCacheAware?: number;
  /** Output tokens per minute. */
  outputTokensPerMinute?: number;
  /** Tokens per minute, input and output together. */
  tokensPerMinute?: number;
  /** Tokens per day. */
  tokensPerDay?: number;
  /** Tool uses per second. */
  toolUsesPerSecond?: number;
}

export interface WorkspaceRateLimitProps {
  /** The workspace's id (`wrkspc_…`). Changing it replaces the limit. */
  workspace: string;
  /**
   * A model the limit covers (`claude-haiku-4-5`). The limit applies to the
   * model's whole rate-limit group, which may hold several models. Set this
   * or `group`.
   */
  model?: string;
  /**
   * A group other than a model's: `batch`, `files`, `skills`, `token_count`
   * or `web_search`. Set this or `model`.
   */
  group?: "batch" | "files" | "skills" | "token_count" | "web_search";
  /**
   * The workspace's own ceilings, each at or below the organization's. A
   * ceiling left out is the organization's.
   */
  limits: WorkspaceRateLimitValues;
}

export interface WorkspaceRateLimitAttributes {
  /** The workspace's id. */
  workspaceId: string;
  /** The id of the organization rate limit this narrows (`rlt_…`). */
  rateLimitId: string;
  /** The models the limit covers; none for a group that is not a model's. */
  models: string[];
  /** The ceilings set on the workspace. */
  limits: WorkspaceRateLimitValues;
}

export interface WorkspaceRateLimit extends Resource<
  "Anthropic.WorkspaceRateLimit",
  WorkspaceRateLimitProps,
  WorkspaceRateLimitAttributes,
  never,
  Providers
> {}

/**
 * A rate limit on one {@link Workspace}, below the organization's: keep a
 * staging workspace or a single team from using the whole organization's
 * capacity.
 *
 * Each limit narrows one of the organization's rate limits, named here by a
 * model it covers or by its group. Destroying the resource gives the
 * workspace the organization's limits back.
 *
 * Managing rate limits takes the organization's Admin API key
 * (`adminApiKey` in the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/api/admin-api/workspaces/rate-limits/update
 *
 * ### Limiting a workspace
 * **Example:** Cap staging's use of a model
 * ```typescript
 * const staging = yield* Anthropic.Workspace("Staging", {});
 * yield* Anthropic.WorkspaceRateLimit("StagingHaiku", {
 *   workspace: staging.workspaceId,
 *   model: "claude-haiku-4-5",
 *   limits: { requestsPerMinute: 100, outputTokensPerMinute: 20_000 },
 * });
 * ```
 *
 * **Example:** Cap batch requests
 * ```typescript
 * yield* Anthropic.WorkspaceRateLimit("StagingBatch", {
 *   workspace: staging.workspaceId,
 *   group: "batch",
 *   limits: { requestsPerMinute: 50 },
 * });
 * ```
 *
 * @resource
 * @product Workspace
 */
export const WorkspaceRateLimit = Resource<WorkspaceRateLimit>("Anthropic.WorkspaceRateLimit");

const WIRE: Record<keyof WorkspaceRateLimitValues, string> = {
  requestsPerMinute: "requests_per_minute",
  inputTokensPerMinute: "input_tokens_per_minute",
  inputTokensPerMinuteCacheAware: "input_tokens_per_minute_cache_aware",
  outputTokensPerMinute: "output_tokens_per_minute",
  tokensPerMinute: "tokens_per_minute",
  tokensPerDay: "tokens_per_day",
  toolUsesPerSecond: "tool_uses_per_second",
};

const PROP = Object.fromEntries(Object.entries(WIRE).map(([prop, wire]) => [wire, prop])) as Record<
  string,
  keyof WorkspaceRateLimitValues
>;

/** The ceilings the workspace itself sets, as props name them. */
const ownLimits = (limit: organizations.WorkspaceRateLimit | undefined) => {
  const own: WorkspaceRateLimitValues = {};
  for (const value of limit?.limits ?? []) {
    const prop = PROP[value.type];
    if (prop !== undefined && value.source.type === "workspace") own[prop] = value.value;
  }
  return own;
};

/** The organization rate limit the props name, by model or by group. */
const resolveRateLimit = Effect.fn(function* (props: {
  readonly model?: string;
  readonly group?: string;
}) {
  const found = yield* organizations.getOrganizationRateLimits
    .items(props.model === undefined ? { group_type: props.group } : { model: props.model })
    .pipe(
      Stream.filter((limit) =>
        props.model === undefined
          ? limit.group.type === props.group
          : (limit.models ?? []).includes(props.model),
      ),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
      asAdmin,
    );
  if (found === undefined) {
    return yield* new WorkspaceRateLimitNotFound({
      message:
        props.model === undefined
          ? `The organization has no rate limit for the group '${props.group}'.`
          : `The organization has no rate limit that covers the model '${props.model}'. Name a model id as the Models API lists it, not an alias.`,
    });
  }
  return found;
});

/** The workspace's view of one organization rate limit. */
const observeLimit = (workspaceId: string, rateLimitId: string) =>
  organizations.getWorkspaceRateLimits
    .items({ workspace_id: workspaceId, include_inherited: true })
    .pipe(
      Stream.filter((limit) => limit.rate_limit_id === rateLimitId),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
      Effect.catchTag("NotFound", () => Effect.undefined),
      asAdmin,
    );

const toAttributes = (
  workspaceId: string,
  rateLimitId: string,
  limit: organizations.WorkspaceRateLimit | undefined,
): WorkspaceRateLimitAttributes => ({
  workspaceId,
  rateLimitId,
  models: limit?.models ?? [],
  limits: ownLimits(limit),
});

export const WorkspaceRateLimitProvider = () =>
  Provider.effect(
    WorkspaceRateLimit,
    Effect.gen(function* () {
      return {
        stables: ["workspaceId", "rateLimitId"],
        diff: Effect.fn(function* ({ news, olds, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (
            news.workspace !== output.workspaceId ||
            (olds !== undefined && (news.model !== olds.model || news.group !== olds.group))
          ) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const limit = yield* observeLimit(output.workspaceId, output.rateLimitId);
          // Nothing of the workspace's own is left: the limit is gone.
          if (Object.keys(ownLimits(limit)).length === 0) return undefined;
          return toAttributes(output.workspaceId, output.rateLimitId, limit);
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          const rateLimitId = output?.rateLimitId ?? (yield* resolveRateLimit(news)).id;

          // Observe — which ceilings the workspace sets itself today. A read
          // just after a write can still show the old limits, so what this
          // stack last set counts as set too: dropping a ceiling the read
          // does not show yet must still hand it back.
          const observed = {
            ...output?.limits,
            ...ownLimits(yield* observeLimit(news.workspace, rateLimitId)),
          };

          // Sync — set what differs, and hand back what the props dropped.
          const changes: Array<{ type: string; value: number | null }> = [];
          for (const [prop, wire] of Object.entries(WIRE) as Array<
            [keyof WorkspaceRateLimitValues, string]
          >) {
            const desired = news.limits[prop];
            if (desired !== undefined && (observed[prop] !== desired || output === undefined)) {
              changes.push({ type: wire, value: desired });
            } else if (desired === undefined && observed[prop] !== undefined) {
              changes.push({ type: wire, value: null });
            }
          }
          const models = (yield* observeLimit(news.workspace, rateLimitId))?.models ?? [];
          if (changes.length > 0) {
            yield* session.note(`Setting rate limit ${rateLimitId} on ${news.workspace}...`);
            yield* organizations
              .updateWorkspaceRateLimits({
                workspace_id: news.workspace,
                rate_limit_id: rateLimitId,
                limits: changes,
              })
              .pipe(asAdmin);
          }
          // What was just written, not a read that may lag behind it.
          return {
            workspaceId: news.workspace,
            rateLimitId,
            models,
            limits: { ...news.limits },
          };
        }),
        // Hands every ceiling back to the organization's.
        delete: Effect.fn(function* ({ output }) {
          // What this stack set and what the API shows: a read can lag a write.
          const observed = {
            ...output.limits,
            ...ownLimits(yield* observeLimit(output.workspaceId, output.rateLimitId)),
          };
          const set = Object.keys(observed) as Array<keyof WorkspaceRateLimitValues>;
          if (set.length === 0) return;
          yield* organizations
            .updateWorkspaceRateLimits({
              workspace_id: output.workspaceId,
              rate_limit_id: output.rateLimitId,
              limits: set.map((prop) => ({ type: WIRE[prop], value: null })),
            })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asAdmin,
            );
        }),
        // A limit carries no marker of who set it, so nothing is listed:
        // archiving a workspace takes its limits with it.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): WorkspaceRateLimitAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );

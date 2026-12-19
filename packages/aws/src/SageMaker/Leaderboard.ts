import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags, type Tags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as EffectStream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export class LeaderboardInvalidProps extends Data.TaggedError("LeaderboardInvalidProps")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class LeaderboardUnexpectedResponse extends Data.TaggedError(
  "LeaderboardUnexpectedResponse",
)<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type LeaderboardType = sagemaker.LeaderboardType;

/**
 * The metrics candidates are expected to report for one evaluation criterion.
 */
export interface LeaderboardRequiredMetric {
  /**
   * Name of the evaluation criterion. Up to 64 letters, numbers, hyphens and
   * underscores.
   */
  CriterionName: string;
  /**
   * Names of the metrics the criterion reports.
   */
  MetricNames: string[];
}

export interface LeaderboardProps {
  /**
   * Name of the leaderboard, unique in the account and region. Up to 63
   * letters, numbers and hyphens. Changing it replaces the leaderboard.
   * @default ${app}-${stage}-${id}
   */
  name?: string;
  /**
   * What kind of candidates the leaderboard ranks. `CUSTOMER_MODEL` ranks
   * your own models. Changing it replaces the leaderboard.
   * @default "CUSTOMER_MODEL"
   */
  type?: LeaderboardType;
  /**
   * A description of the leaderboard. SageMaker has no update API for
   * leaderboards, so changing it replaces the leaderboard.
   */
  description?: string;
  /**
   * The metrics each candidate is expected to report, grouped by evaluation
   * criterion. SageMaker stores the list but does not check candidates
   * against it. Changing it replaces the leaderboard.
   */
  requiredMetrics?: LeaderboardRequiredMetric[];
  /**
   * Tags to associate with the leaderboard. Merged with internal Alchemy
   * tags.
   */
  tags?: Record<string, string>;
}

export interface Leaderboard extends Resource<
  "AWS.SageMaker.Leaderboard",
  LeaderboardProps,
  {
    /**
     * ARN of the leaderboard.
     */
    leaderboardArn: string;
    /**
     * Name of the leaderboard.
     */
    leaderboardName: string;
    /**
     * What kind of candidates the leaderboard ranks.
     */
    type: LeaderboardType;
    /**
     * The description of the leaderboard.
     */
    description: string | undefined;
    /**
     * The metrics each candidate is expected to report.
     */
    requiredMetrics: LeaderboardRequiredMetric[];
  },
  never,
  Providers,
  LeaderboardLookup
> {}

/**
 * Props for {@link Leaderboard.lookup}: find a leaderboard this stack doesn't
 * manage, in the ambient account and region.
 */
export interface LeaderboardLookup {
  /** The name of the existing leaderboard. */
  name: string;
}

/**
 * A SageMaker leaderboard, which ranks candidates (such as your models) by
 * the evaluation metrics added to them. Add candidates with
 * `AWS.SageMaker.LeaderboardCandidate`, or from a runtime with
 * `AWS.SageMaker.AddCandidate`. Destroying the leaderboard deletes every
 * candidate on it.
 *
 * ### Creating Leaderboards
 * **Example:** Basic Leaderboard
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const leaderboard = yield* AWS.SageMaker.Leaderboard("Support", {});
 * ```
 *
 * **Example:** Leaderboard with Required Metrics
 * ```typescript
 * const leaderboard = yield* AWS.SageMaker.Leaderboard("Support", {
 *   description: "Support-bot models ranked by answer quality",
 *   requiredMetrics: [
 *     { CriterionName: "correctness", MetricNames: ["score", "pass_rate"] },
 *   ],
 * });
 * ```
 *
 * ### Ranking Candidates
 * **Example:** Add a Candidate
 * ```typescript
 * const candidate = yield* AWS.SageMaker.LeaderboardCandidate("NovaLite", {
 *   leaderboardArn: leaderboard.leaderboardArn,
 *   displayName: "Nova Lite",
 *   candidateConfig: {
 *     CustomerModelConfig: {
 *       ModelRef: "amazon.nova-lite-v1:0",
 *       EvalCriteriaArn: criteriaArn,
 *     },
 *   },
 *   evaluationResults: [
 *     {
 *       CriterionName: "correctness",
 *       Metrics: { score: 0.91 },
 *       RecordedAt: "2026-11-30T00:00:00Z",
 *     },
 *   ],
 * });
 * ```
 *
 * ### Looking up an existing leaderboard
 * `Leaderboard.lookup` references a leaderboard Alchemy doesn't manage
 * (created in the console or by another stack), found by `name`. It is read
 * during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing leaderboard
 * ```typescript
 * const existing = AWS.SageMaker.Leaderboard.lookup({ name: "my-leaderboard" });
 * ```
 *
 * @resource
 */
export const Leaderboard = Resource<Leaderboard>("AWS.SageMaker.Leaderboard");

const createLeaderboardName = (id: string, props: { name?: string | undefined }) =>
  props.name ? Effect.succeed(props.name) : createPhysicalName({ id, maxLength: 63 });

/**
 * Leaderboards are addressed by ARN, so a name is resolved through the
 * listing. Stops at the first match.
 */
const findLeaderboardArn = (name: string) =>
  sagemaker.listLeaderboards.items({}).pipe(
    EffectStream.filter((summary) => summary.Name === name && summary.Arn !== undefined),
    EffectStream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value.Arn : undefined)),
  );

const toAttrs = (
  arn: string,
  described: sagemaker.GetLeaderboardResponse,
): Leaderboard["Attributes"] => ({
  leaderboardArn: described.Arn ?? arn,
  leaderboardName: described.Name ?? "",
  type: described.Type ?? "CUSTOMER_MODEL",
  description: described.Description,
  requiredMetrics: (described.RequiredMetrics ?? []).map((metric) => ({
    CriterionName: metric.CriterionName,
    MetricNames: [...metric.MetricNames],
  })),
});

const readLeaderboard = Effect.fn(function* (arn: string) {
  const described = yield* sagemaker
    .getLeaderboard({ Arn: arn })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.undefined));
  return described ? toAttrs(arn, described) : undefined;
});

// GetLeaderboard never returns tags; ListTags does.
const fetchLeaderboardTags = Effect.fn(function* (arn: string) {
  const tags = yield* sagemaker.listTags.items({ ResourceArn: arn }).pipe(
    EffectStream.runCollect,
    Effect.map((chunk) => Array.from(chunk)),
  );
  return Object.fromEntries(
    tags.flatMap((tag) => (tag.Key !== undefined ? [[tag.Key, tag.Value ?? ""]] : [])),
  );
});

// DeleteLeaderboard fails with ConflictException while the leaderboard still
// has candidates. Delete removes them first; the bounded retry covers the
// moment before the deletes are visible.
// Explicitly typed so Retry.Return's conditional type never reaches
// declaration emit (it would widen AWS.providers() to unknown downstream).
const retryWhileHasCandidates = <A, E extends { readonly _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) => e._tag === "ConflictException",
    schedule: Schedule.max([Schedule.spaced("2 seconds"), Schedule.recurs(8)]),
  });

export const LeaderboardProvider = () =>
  Provider.effect(
    Leaderboard,
    Effect.gen(function* () {
      return {
        stables: ["leaderboardArn", "leaderboardName", "type", "requiredMetrics"],
        list: () =>
          Effect.gen(function* () {
            const summaries = yield* sagemaker.listLeaderboards.items({}).pipe(
              EffectStream.runCollect,
              Effect.map((chunk) => Array.from(chunk)),
            );
            const all = yield* Effect.forEach(
              summaries.flatMap((summary) => (summary.Arn !== undefined ? [summary.Arn] : [])),
              (arn) => readLeaderboard(arn),
              { concurrency: 4 },
            );
            return all.flatMap((attrs) => (attrs ? [attrs] : []));
          }),
        lookup: Effect.fn(function* ({ name }) {
          const arn = yield* findLeaderboardArn(name);
          return arn === undefined ? undefined : yield* readLeaderboard(arn);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const arn =
            output?.leaderboardArn ??
            (yield* findLeaderboardArn(yield* createLeaderboardName(id, olds ?? {})));
          if (arn === undefined) return undefined;
          const attrs = yield* readLeaderboard(arn);
          if (!attrs) return undefined;
          const tags = yield* fetchLeaderboardTags(attrs.leaderboardArn);
          return (yield* hasAlchemyTags(id, tags as Tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (!isResolved(news)) return;
          if (olds === undefined) return;
          // SageMaker has no UpdateLeaderboard — everything except tags
          // replaces. The name is compared against the deployed one so a
          // change in the name generator never replaces a leaderboard.
          const oldName = output?.leaderboardName ?? (yield* createLeaderboardName(id, olds));
          const newName = news.name ?? oldName;
          const identity = (props: LeaderboardProps) => [
            props.type ?? "CUSTOMER_MODEL",
            props.description ?? "",
            props.requiredMetrics ?? [],
          ];
          if (
            oldName !== newName ||
            JSON.stringify(identity(olds)) !== JSON.stringify(identity(news))
          ) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          if (!news) {
            return yield* new LeaderboardInvalidProps({
              message: "SageMaker Leaderboard requires props",
            });
          }
          const name = output?.leaderboardName ?? (yield* createLeaderboardName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...internalTags, ...news.tags };

          // Observe — by cached ARN first, then by name (lost state).
          let attrs =
            output?.leaderboardArn !== undefined
              ? yield* readLeaderboard(output.leaderboardArn)
              : undefined;
          if (attrs === undefined) {
            const found = yield* findLeaderboardArn(name);
            attrs = found !== undefined ? yield* readLeaderboard(found) : undefined;
          }

          // Ensure — create if missing; ResourceAlreadyExists means a
          // concurrent create won the race, so re-observe by name.
          if (attrs === undefined) {
            const created = yield* sagemaker
              .createLeaderboard({
                Name: name,
                Type: news.type ?? "CUSTOMER_MODEL",
                Description: news.description,
                RequiredMetrics: news.requiredMetrics,
                Tags: Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value })),
              })
              .pipe(Effect.catchTag("ResourceAlreadyExists", () => Effect.undefined));
            const arn = created?.Arn ?? (yield* findLeaderboardArn(name));
            attrs = arn !== undefined ? yield* readLeaderboard(arn) : undefined;
            if (attrs === undefined) {
              return yield* new LeaderboardUnexpectedResponse({
                message: `failed to read created leaderboard ${name}`,
              });
            }
          }

          // Sync tags — diff against OBSERVED cloud tags.
          const currentTags = yield* fetchLeaderboardTags(attrs.leaderboardArn);
          const { removed, upsert } = diffTags(currentTags, desiredTags);
          if (removed.length > 0) {
            yield* sagemaker.deleteTags({ ResourceArn: attrs.leaderboardArn, TagKeys: removed });
          }
          if (upsert.length > 0) {
            yield* sagemaker.addTags({
              ResourceArn: attrs.leaderboardArn,
              Tags: upsert.map(({ Key, Value }) => ({ Key, Value })),
            });
          }

          yield* session.note(attrs.leaderboardArn);
          return attrs;
        }),
        delete: Effect.fn(function* ({ output }) {
          // Candidates the runtime added (AddCandidate) are the leaderboard's
          // data, and it can't be deleted while it has any. Declared
          // LeaderboardCandidates are already gone: the engine deletes them
          // first.
          yield* sagemaker.listCandidates.items({ LeaderboardArn: output.leaderboardArn }).pipe(
            EffectStream.runForEach((candidate) =>
              sagemaker
                .deleteCandidate({
                  LeaderboardArn: output.leaderboardArn,
                  CandidateId: candidate.CandidateId,
                })
                .pipe(Effect.catchTag("ResourceNotFound", () => Effect.void)),
            ),
            Effect.catchTag("ResourceNotFound", () => Effect.void),
          );
          yield* retryWhileHasCandidates(
            sagemaker.deleteLeaderboard({ Arn: output.leaderboardArn }),
          ).pipe(Effect.catchTag("ResourceNotFound", () => Effect.void));
        }),
      };
    }),
  );

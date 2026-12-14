import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags, type Tags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as EffectStream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export class HubUnexpectedResponse extends Data.TaggedError("HubUnexpectedResponse")<{
  readonly message: string;
}> {}

export interface HubProps {
  /**
   * Name of the hub, unique in the account and region. Up to 63 letters,
   * numbers and hyphens, not starting with "SageMaker". Changing it replaces
   * the hub.
   * @default ${app}-${stage}-${id}
   */
  name?: string;
  /**
   * A description of the hub.
   * @default the hub's name
   */
  description?: string;
  /**
   * The name shown for the hub in SageMaker Studio.
   */
  displayName?: string;
  /**
   * Keywords to find the hub by in SageMaker Studio.
   */
  searchKeywords?: string[];
  /**
   * S3 location the hub stores imported content in. Changing it replaces the
   * hub.
   */
  s3OutputPath?: string;
  /**
   * Tags to associate with the hub. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Hub extends Resource<
  "AWS.SageMaker.Hub",
  HubProps,
  {
    /** ARN of the hub. */
    hubArn: string;
    /** Name of the hub. */
    hubName: string;
    /** The description of the hub. */
    description: string | undefined;
    /** The name shown for the hub in SageMaker Studio. */
    displayName: string | undefined;
    /** Keywords to find the hub by. */
    searchKeywords: string[];
    /** S3 location the hub stores imported content in. */
    s3OutputPath: string | undefined;
  },
  never,
  Providers,
  HubLookup
> {}

/**
 * Props for {@link Hub.lookup}: find a hub this stack doesn't manage, in the
 * ambient account and region.
 */
export interface HubLookup {
  /** The name of the existing hub. */
  name: string;
}

/**
 * A private SageMaker hub: a registry for your own models, notebooks,
 * datasets and JSON documents such as evaluation criteria.
 *
 * ### Creating Hubs
 * **Example:** Basic Hub
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const hub = yield* AWS.SageMaker.Hub("Evals", {});
 * ```
 *
 * **Example:** Hub Shown in SageMaker Studio
 * ```typescript
 * const hub = yield* AWS.SageMaker.Hub("Evals", {
 *   description: "Evaluation criteria for the support bot",
 *   displayName: "Support evals",
 *   searchKeywords: ["support", "evaluation"],
 * });
 * ```
 *
 * ### Storing Evaluation Criteria
 * **Example:** Criteria a Model Monitor Scores Against
 * ```typescript
 * const criteria = yield* AWS.SageMaker.EvaluationCriteria("Correctness", {
 *   hubName: hub.hubName,
 *   document: {
 *     CustomBenchmark: { Scorers: [{ BuiltInEvaluator: "Builtin.Correctness" }] },
 *   },
 * });
 * ```
 *
 * ### Looking up an existing hub
 * `Hub.lookup` references a hub Alchemy doesn't manage, found by `name`. It
 * is read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing hub
 * ```typescript
 * const hub = AWS.SageMaker.Hub.lookup({ name: "my-hub" });
 * ```
 *
 * @resource
 */
export const Hub = Resource<Hub>("AWS.SageMaker.Hub");

/**
 * SageMaker reserves hub names that start with "SageMaker" (an app named
 * `SageMakerEvals` generates one), so a generated name that would is prefixed.
 */
const createHubName = (id: string, props: { name?: string | undefined }) =>
  props.name
    ? Effect.succeed(props.name)
    : createPhysicalName({ id, maxLength: 59 }).pipe(
        Effect.map((name) => (/^sagemaker/i.test(name) ? `hub-${name}` : name)),
      );

const readHub = Effect.fn(function* (name: string) {
  const described = yield* sagemaker
    .describeHub({ HubName: name })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.undefined));
  if (described === undefined) return undefined;
  return {
    hubArn: described.HubArn,
    hubName: described.HubName,
    description: described.HubDescription,
    displayName: described.HubDisplayName,
    searchKeywords: [...(described.HubSearchKeywords ?? [])],
    s3OutputPath: described.S3StorageConfig?.S3OutputPath,
  } satisfies Hub["Attributes"];
});

const fetchHubTags = Effect.fn(function* (arn: string) {
  const tags = yield* sagemaker.listTags.items({ ResourceArn: arn }).pipe(
    EffectStream.runCollect,
    Effect.map((chunk) => Array.from(chunk)),
  );
  return Object.fromEntries(
    tags.flatMap((tag) => (tag.Key !== undefined ? [[tag.Key, tag.Value ?? ""]] : [])),
  );
});

const sameKeywords = (a: string[], b: string[]) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export const HubProvider = () =>
  Provider.effect(
    Hub,
    Effect.gen(function* () {
      return {
        stables: ["hubArn", "hubName", "s3OutputPath"],
        list: () =>
          Effect.gen(function* () {
            const hubs = yield* sagemaker.listHubs({});
            const all = yield* Effect.forEach(
              // The AWS-owned public hub is listed too; it isn't ours.
              (hubs.HubSummaries ?? []).filter((hub) => hub.HubName !== "SageMakerPublicHub"),
              (hub) => readHub(hub.HubName),
              { concurrency: 4 },
            );
            return all.flatMap((attrs) => (attrs ? [attrs] : []));
          }),
        lookup: Effect.fn(function* ({ name }) {
          return yield* readHub(name);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const attrs = yield* readHub(output?.hubName ?? (yield* createHubName(id, olds ?? {})));
          if (!attrs) return undefined;
          const tags = yield* fetchHubTags(attrs.hubArn);
          return (yield* hasAlchemyTags(id, tags as Tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (!isResolved(news)) return;
          if (olds === undefined) return;
          // Compare against the deployed name so a change in the name
          // generator never replaces a hub.
          const oldName = output?.hubName ?? (yield* createHubName(id, olds));
          if ((news.name ?? oldName) !== oldName || news.s3OutputPath !== olds.s3OutputPath) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.hubName ?? (yield* createHubName(id, news));
          const description = news.description ?? name;
          const desiredTags = { ...(yield* createInternalTags(id)), ...news.tags };

          // Observe, then ensure. ResourceInUse means a concurrent create
          // won the race; the re-read below picks it up.
          let attrs = yield* readHub(name);
          if (attrs === undefined) {
            yield* sagemaker
              .createHub({
                HubName: name,
                HubDescription: description,
                HubDisplayName: news.displayName,
                HubSearchKeywords: news.searchKeywords,
                S3StorageConfig:
                  news.s3OutputPath !== undefined ? { S3OutputPath: news.s3OutputPath } : undefined,
                Tags: Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value })),
              })
              .pipe(Effect.catchTag("ResourceInUse", () => Effect.void));
            attrs = yield* readHub(name);
          }

          // Sync the mutable settings against what is deployed.
          if (
            attrs !== undefined &&
            (attrs.description !== description ||
              (news.displayName !== undefined && attrs.displayName !== news.displayName) ||
              !sameKeywords(attrs.searchKeywords, news.searchKeywords ?? []))
          ) {
            yield* sagemaker.updateHub({
              HubName: name,
              HubDescription: description,
              HubDisplayName: news.displayName,
              HubSearchKeywords: news.searchKeywords ?? [],
            });
            attrs = yield* readHub(name);
          }
          if (attrs === undefined) {
            return yield* new HubUnexpectedResponse({
              message: `SageMaker hub ${name} was not found after create`,
            });
          }

          // Sync tags against the observed ones.
          const { removed, upsert } = diffTags(yield* fetchHubTags(attrs.hubArn), desiredTags);
          if (removed.length > 0) {
            yield* sagemaker.deleteTags({ ResourceArn: attrs.hubArn, TagKeys: removed });
          }
          if (upsert.length > 0) {
            yield* sagemaker.addTags({ ResourceArn: attrs.hubArn, Tags: upsert });
          }

          yield* session.note(attrs.hubArn);
          return attrs;
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* sagemaker
            .deleteHub({ HubName: output.hubName })
            .pipe(Effect.catchTag("ResourceNotFound", () => Effect.void));
        }),
      };
    }),
  );

import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { observedTags, syncTags, unlessSpaceGone } from "./common.ts";
import { createUrlSafeName } from "./Domain.ts";

export interface SpaceProps {
  /**
   * Name of the space: 3-64 lowercase letters, numbers and hyphens.
   * @default a generated lowercase physical name
   */
  spaceName?: string;
  /**
   * ID of the domain the space is created in. Changing the domain replaces
   * the space.
   */
  domainId: string;
  /**
   * ARN of the space operator role, which CloudWatch Omni assumes to read
   * telemetry and operate on resources for the space. It must be in the
   * same account, trust `cloudwatch.amazonaws.com`, and carry the
   * `CloudWatchOmniSpaceAccessPolicy` managed policy. Changing the role
   * replaces the space.
   */
  dataAccessRoleArn: string;
  /**
   * ARN of the IAM role Bedrock AgentCore assumes to run online agent
   * evaluations on the space's telemetry. Omit for a space that doesn't
   * use online evaluations.
   */
  agentCoreEvaluationRoleArn?: string;
  /**
   * How the space's data is encrypted at rest.
   * @default an AWS owned key
   */
  encryptionConfiguration?: omni.EncryptionConfiguration;
  /**
   * The Region of the IAM Identity Center instance the space signs people
   * in with, when that differs from the space's own Region.
   */
  identityCenterConfiguration?: omni.SpaceIdentityCenterConfiguration;
  /**
   * Tags to apply to the space. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Space extends Resource<
  "AWS.CloudWatchOmni.Space",
  SpaceProps,
  {
    /**
     * Service-generated ID of the space.
     */
    spaceId: string;
    /**
     * ARN of the space.
     */
    spaceArn: string;
    /**
     * Name of the space.
     */
    spaceName: string;
  },
  never,
  Providers,
  SpaceLookup
> {}

/**
 * Props for {@link Space.lookup}: find a space this stack doesn't manage, in
 * the ambient account and region.
 */
export interface SpaceLookup {
  /** The name of the existing space. */
  spaceName: string;
}

/**
 * A CloudWatch Omni space: the container, inside a domain, that SLOs,
 * alerts and dashboards live in and that telemetry queries run against.
 *
 * ### Creating a Space
 * **Example:** A space with its operator role
 * ```typescript
 * import * as CloudWatchOmni from "@alchemy.run/aws/CloudWatchOmni";
 *
 * const { accountId } = yield* AWS.AWSEnvironment.current;
 *
 * const role = yield* AWS.IAM.Role("SpaceOperator", {
 *   assumeRolePolicyDocument: {
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: { Service: "cloudwatch.amazonaws.com" },
 *         Action: ["sts:AssumeRole", "sts:TagSession", "sts:SetSourceIdentity", "sts:SetContext"],
 *         Condition: { StringEquals: { "aws:SourceAccount": accountId } },
 *       },
 *     ],
 *   },
 *   managedPolicyArns: ["arn:aws:iam::aws:policy/CloudWatchOmniSpaceAccessPolicy"],
 * });
 *
 * const domain = yield* CloudWatchOmni.Domain("Observability", {
 *   domainName: "acme-observability",
 * });
 *
 * const space = yield* CloudWatchOmni.Space("Production", {
 *   domainId: domain.domainId,
 *   dataAccessRoleArn: role.roleArn,
 * });
 * ```
 *
 * **Example:** Encrypt the space with your own KMS key
 * ```typescript
 * const space = yield* CloudWatchOmni.Space("Production", {
 *   domainId: domain.domainId,
 *   dataAccessRoleArn: role.roleArn,
 *   encryptionConfiguration: {
 *     encryptionStrategy: "CUSTOMER_MANAGED",
 *     kmsKeyArn: key.keyArn,
 *   },
 * });
 * ```
 *
 * ### Looking up an existing space
 * `Space.lookup` references a space Alchemy doesn't manage (created in the
 * console or by another stack), found by `spaceName`. It is read during
 * plan/deploy and never created, updated or deleted.
 *
 * **Example:** Create an SLO in the account's existing space
 * ```typescript
 * const space = AWS.CloudWatchOmni.Space.lookup({ spaceName: "production" });
 *
 * const slo = yield* CloudWatchOmni.Slo("CheckoutAvailability", {
 *   spaceId: space.spaceId,
 *   // ...
 * });
 * ```
 *
 * @resource
 */
export const Space = Resource<Space>("AWS.CloudWatchOmni.Space");

export const SpaceProvider = () =>
  Provider.effect(
    Space,
    Effect.gen(function* () {
      const createSpaceName = Effect.fn(function* (
        id: string,
        props: Pick<SpaceProps, "spaceName">,
      ) {
        return props.spaceName ?? (yield* createUrlSafeName(id, 64));
      });

      // GetSpace answers AccessDeniedException for a space that doesn't
      // exist, so existence is read from the account's listing first.
      const findSummary = (match: (summary: omni.SpaceSummary) => boolean) =>
        omni.listSpaces.items({}).pipe(
          Stream.filter(match),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );

      // A space's ID is generated by the service, so without one it is
      // found by name among the account's spaces.
      const observe = Effect.fn(function* (spaceName: string, spaceId: string | undefined) {
        const summary = yield* findSummary((space) =>
          spaceId === undefined ? space.name === spaceName : space.spaceId === spaceId,
        );
        if (summary === undefined) return undefined;
        return yield* unlessSpaceGone(
          summary.spaceId,
          omni.getSpace({ spaceId: summary.spaceId }).pipe(
            Effect.map((r): omni.Space | undefined => r.space),
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          ),
        );
      });

      const attributes = (space: omni.Space) => ({
        spaceId: space.spaceId,
        spaceArn: space.spaceArn,
        spaceName: space.name,
      });

      return Space.Provider.of({
        stables: ["spaceId", "spaceArn"],
        list: () =>
          omni.listSpaces.items({}).pipe(
            Stream.map((summary) => ({
              spaceId: summary.spaceId,
              spaceArn: summary.spaceArn,
              spaceName: summary.name,
            })),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
            Effect.catchTag("ResourceNotFoundException", () => Effect.succeed([])),
          ),
        lookup: Effect.fn(function* ({ spaceName }) {
          const found = yield* observe(spaceName, undefined);
          return found === undefined ? undefined : attributes(found);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const spaceName = output?.spaceName ?? (yield* createSpaceName(id, olds ?? {}));
          const found = yield* observe(spaceName, output?.spaceId);
          if (found === undefined) return undefined;
          const attrs = attributes(found);
          const tags = yield* observedTags(found.spaceArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news) || olds === undefined) return undefined;
          // A space cannot move between domains, and UpdateSpace has no way
          // to change the operator role.
          if (
            olds.domainId !== news.domainId ||
            olds.dataAccessRoleArn !== news.dataAccessRoleArn
          ) {
            return { action: "replace" } as const;
          }
          // fall through: engine default update logic for mutable fields
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const spaceName =
            news.spaceName ?? output?.spaceName ?? (yield* createSpaceName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };

          // 1. OBSERVE — `output` only caches the ID; the space may be gone.
          let live = yield* observe(spaceName, output?.spaceId);

          if (live === undefined) {
            // 2. ENSURE — the client token makes a retried create return the
            //    same space instead of a second one.
            live = yield* omni
              .createSpace({
                clientToken: spaceName,
                name: spaceName,
                domainId: news.domainId,
                dataAccessRoleArn: news.dataAccessRoleArn,
                agentCoreEvaluationRoleArn: news.agentCoreEvaluationRoleArn,
                encryptionConfiguration: news.encryptionConfiguration,
                identityCenterConfiguration: news.identityCenterConfiguration,
                tags: desiredTags,
              })
              .pipe(Effect.map((r) => r.space));
          }

          // 3. SYNC — each mutable aspect the props set, against observed
          //    state. UpdateSpace changes only what it is given.
          const nameChanged = live.name !== spaceName;
          const evaluationRoleChanged =
            news.agentCoreEvaluationRoleArn !== undefined &&
            news.agentCoreEvaluationRoleArn !== live.agentCoreEvaluationRoleArn;
          const encryptionChanged =
            news.encryptionConfiguration !== undefined &&
            (news.encryptionConfiguration.encryptionStrategy !==
              (live.encryptionConfiguration?.encryptionStrategy ?? "AWS_OWNED") ||
              news.encryptionConfiguration.kmsKeyArn !== live.encryptionConfiguration?.kmsKeyArn);
          const identityCenterChanged =
            news.identityCenterConfiguration !== undefined &&
            news.identityCenterConfiguration.region !== live.identityCenterConfiguration?.region;
          if (nameChanged || evaluationRoleChanged || encryptionChanged || identityCenterChanged) {
            live = yield* omni
              .updateSpace({
                spaceId: live.spaceId,
                name: nameChanged ? spaceName : undefined,
                agentCoreEvaluationRoleArn: evaluationRoleChanged
                  ? news.agentCoreEvaluationRoleArn
                  : undefined,
                encryptionConfiguration: encryptionChanged
                  ? news.encryptionConfiguration
                  : undefined,
                identityCenterConfiguration: identityCenterChanged
                  ? news.identityCenterConfiguration
                  : undefined,
              })
              .pipe(Effect.map((r) => r.space));
          }

          // 3b. SYNC TAGS — against observed cloud tags, so adoption converges.
          yield* syncTags(live.spaceArn, desiredTags);

          yield* session.note(live.spaceId);
          return attributes(live);
        }),
        delete: Effect.fn(function* ({ output }) {
          // Deleting a space that is already gone answers AccessDeniedException.
          yield* unlessSpaceGone(output.spaceId, omni.deleteSpace({ spaceId: output.spaceId }));
        }),
      });
    }),
  );

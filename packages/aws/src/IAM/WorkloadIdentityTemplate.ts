import * as iam from "@distilled.cloud/aws/iam";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { AWSEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import { toTagRecord } from "./common.ts";
import type { PolicyDocument } from "./Policy.ts";

/**
 * A template definition an AWS service publishes: the path pattern and the
 * attestation policy for its workloads, written for you.
 *
 * - `eks.amazonaws.com/account-provider-default:1` — a pod, by Region,
 *   cluster, namespace and service account.
 * - `eks.amazonaws.com/account-provider-mesh:1` — a pod of a cluster under
 *   a service mesh.
 * - `bedrock-agentcore.amazonaws.com/runtime/account-provider-default:1` —
 *   an AgentCore Runtime, by Region, name and id.
 * - `bedrock-agentcore.amazonaws.com/runtime/account-provider-session:1` —
 *   one identity for each session of an AgentCore Runtime.
 * - `bedrock-agentcore.amazonaws.com/gateway/account-provider-default:1` —
 *   an AgentCore Gateway, by Region, name and id.
 *
 * The `org-provider-account-template-*` definitions are for a provider of a
 * whole organization.
 */
export type WorkloadIdentityTemplateDefinition =
  | "eks.amazonaws.com/account-provider-default:1"
  | "eks.amazonaws.com/account-provider-mesh:1"
  | "bedrock-agentcore.amazonaws.com/runtime/account-provider-default:1"
  | "bedrock-agentcore.amazonaws.com/runtime/account-provider-session:1"
  | "bedrock-agentcore.amazonaws.com/gateway/account-provider-default:1"
  | (string & {});

export interface WorkloadIdentityTemplateProps {
  /**
   * Name of the template: up to 128 letters, digits, underscores and
   * hyphens. If omitted, a unique name is generated. Changing it replaces
   * the template.
   */
  name?: string;
  /**
   * The ARN of the provider the template's identities are issued under.
   * Changing it replaces the template.
   */
  workloadIdentityProviderArn: string;
  /**
   * A template definition an AWS service publishes, which writes the path
   * pattern and the attestation policy. Set either this, or `pathPattern`
   * with `attestationPolicy`. Changing it replaces the template.
   */
  definition?: WorkloadIdentityTemplateDefinition;
  /**
   * How each workload's name is built from the facts its service attests,
   * each segment plain text or one placeholder:
   * `"{aws:RequestedRegion}/eks/{aws:WorkloadAttestation/aws/eks/Namespace}"`.
   * Changing it replaces the template.
   */
  pathPattern?: string;
  /**
   * The start of every identifier under the template, before the path
   * pattern. Changing it replaces the template.
   */
  pathPrefix?: string;
  /**
   * Which service may attest workloads for this template, and which facts
   * must match. A template with none issues nothing. It can be changed in
   * place. A `definition` writes its own, which cannot be overridden.
   */
  attestationPolicy?: PolicyDocument;
  /**
   * What the template is for. Changing it replaces the template.
   */
  description?: string;
  /**
   * Tags on the template.
   */
  tags?: Record<string, string>;
}

export interface WorkloadIdentityTemplate extends Resource<
  "AWS.IAM.WorkloadIdentityTemplate",
  WorkloadIdentityTemplateProps,
  {
    /** The ARN of the template: what a Runtime, Gateway or Pod Identity association is pointed at. */
    workloadIdentityTemplateArn: string;
    /** The name of the template. */
    name: string;
    /** The stable unique ID of the template. */
    templateId: string;
    /** The ARN of the provider the template's identities are issued under. */
    workloadIdentityProviderArn: string;
    /** How each workload's name is built. */
    pathPattern: string;
    /** The start of every identifier under the template, when there is one. */
    pathPrefix: string | undefined;
    /** The tags on the template. */
    tags: Record<string, string>;
  },
  never,
  Providers,
  WorkloadIdentityTemplateLookup
> {}

/**
 * Props for {@link WorkloadIdentityTemplate.lookup}: find a template this
 * stack doesn't manage, in the ambient account.
 */
export interface WorkloadIdentityTemplateLookup {
  /** The name of the existing template. */
  name: string;
}

/** A template sets either `definition`, or `pathPattern`, and not both. */
export class WorkloadIdentityTemplateSource extends Data.TaggedError(
  "WorkloadIdentityTemplateSource",
)<{ readonly message: string }> {}

/**
 * An IAM workload identity template: the rule that names every workload of
 * one service, built from the facts that service attests about each one
 * (where it runs, which version, which session). IAM keeps the template,
 * not a record per workload.
 *
 * Point a service at the template and each of its workloads gets an
 * identity on the role session it already uses: set
 * `workloadIdentityTemplateArn` on an `AWS.BedrockAgentCore.Runtime` or
 * `Gateway`, or on an `AWS.EKS.PodIdentityAssociation`. A policy then
 * admits one workload, not everything that shares its role, by matching
 * `aws:OriginIdentity/Subject` and `aws:OriginIdentity/Issuer`.
 *
 * A template's name, prefix and pattern are fixed: every identifier it
 * builds depends on them, so changing one replaces the template. Its
 * attestation policy and tags change in place.
 *
 * ### From a service's definition
 * **Example:** One identity per session of an AgentCore Runtime
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const agents = yield* AWS.IAM.WorkloadIdentityProvider("Agents");
 *
 * const perSession = yield* AWS.IAM.WorkloadIdentityTemplate("PerSession", {
 *   workloadIdentityProviderArn: agents.workloadIdentityProviderArn,
 *   definition: "bedrock-agentcore.amazonaws.com/runtime/account-provider-session:1",
 * });
 * ```
 *
 * **Example:** Pods, by cluster, namespace and service account
 * ```typescript
 * const pods = yield* AWS.IAM.WorkloadIdentityTemplate("Pods", {
 *   workloadIdentityProviderArn: agents.workloadIdentityProviderArn,
 *   definition: "eks.amazonaws.com/account-provider-default:1",
 * });
 * ```
 *
 * ### With a pattern of your own
 * **Example:** Pods named without their Region
 * ```typescript
 * const pods = yield* AWS.IAM.WorkloadIdentityTemplate("Pods", {
 *   workloadIdentityProviderArn: agents.workloadIdentityProviderArn,
 *   pathPattern:
 *     "eks/{aws:WorkloadAttestation/aws/eks/ClusterName}/ns/{aws:WorkloadAttestation/aws/eks/Namespace}/sa/{aws:WorkloadAttestation/aws/eks/ServiceAccount}",
 *   attestationPolicy: {
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: { Service: "pods.eks.amazonaws.com" },
 *         Action: ["sts:IssueWorkloadIdentityContext"],
 *       },
 *     ],
 *   },
 * });
 * ```
 *
 * @resource
 */
export const WorkloadIdentityTemplate = Resource<WorkloadIdentityTemplate>(
  "AWS.IAM.WorkloadIdentityTemplate",
);

export const WorkloadIdentityTemplateProvider = () =>
  Provider.effect(
    WorkloadIdentityTemplate,
    Effect.gen(function* () {
      const toName = (id: string, props: { name?: string } = {}) =>
        props.name
          ? Effect.succeed(props.name)
          : // A template's name allows no period.
            createPhysicalName({ id, maxLength: 128 });

      const arnOf = (name: string) =>
        Effect.map(
          AWSEnvironment.current,
          ({ accountId, partition }) =>
            `arn:${partition}:iam::${accountId}:workload-identity-template/${name}`,
        );

      const read = Effect.fn(function* (arn: string) {
        const found = yield* iam
          .getWorkloadIdentityTemplate({ WorkloadIdentityTemplateArn: arn })
          .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.undefined));
        if (found === undefined) return undefined;
        return {
          workloadIdentityTemplateArn: found.Arn,
          name: found.Name,
          templateId: found.TemplateId,
          workloadIdentityProviderArn: found.WorkloadIdentityProviderArn,
          pathPattern: found.PathPattern,
          pathPrefix: found.PathPrefix,
          tags: toTagRecord(found.Tags),
        } satisfies WorkloadIdentityTemplate["Attributes"];
      });

      const same = (a: PolicyDocument | undefined, b: string | undefined) =>
        JSON.stringify(a ?? null) === JSON.stringify(b === undefined ? null : JSON.parse(b));

      return {
        stables: ["workloadIdentityTemplateArn", "name", "templateId"],
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* toName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            news.workloadIdentityProviderArn !==
              (output?.workloadIdentityProviderArn ?? olds.workloadIdentityProviderArn) ||
            news.definition !== olds.definition ||
            news.pathPattern !== olds.pathPattern ||
            news.pathPrefix !== olds.pathPrefix ||
            news.description !== olds.description
          ) {
            return { action: "replace" } as const;
          }
        }),
        lookup: Effect.fn(function* ({ name }) {
          return yield* read(yield* arnOf(name));
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const arn =
            output?.workloadIdentityTemplateArn ?? (yield* arnOf(yield* toName(id, olds)));
          const attrs = yield* read(arn);
          if (attrs === undefined) return undefined;
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          if ((news.definition === undefined) === (news.pathPattern === undefined)) {
            return yield* Effect.die(
              new WorkloadIdentityTemplateSource({
                message: `AWS.IAM.WorkloadIdentityTemplate '${id}' needs either a definition, or a pathPattern.`,
              }),
            );
          }
          const name = output?.name ?? (yield* toName(id, news));
          const arn = output?.workloadIdentityTemplateArn ?? (yield* arnOf(name));
          const { partition } = yield* AWSEnvironment.current;
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };
          const Tags = Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value }));

          let observed = yield* read(arn);
          if (observed === undefined) {
            yield* (
              news.definition !== undefined
                ? iam.createWorkloadIdentityTemplate({
                    // A definition takes everything as replacement values.
                    TemplateDefinition: {
                      TemplateDefinitionArn: `arn:${partition}:iam::aws:workload-identity-template-definition/${news.definition}`,
                      ReplacementValues: {
                        Name: { Values: [name] },
                        WorkloadIdentityProviderArn: {
                          Values: [news.workloadIdentityProviderArn],
                        },
                        ...(news.pathPrefix === undefined
                          ? {}
                          : { PathPrefix: { Values: [news.pathPrefix] } }),
                      },
                    },
                    Tags,
                  })
                : iam.createWorkloadIdentityTemplate({
                    Name: name,
                    WorkloadIdentityProviderArn: news.workloadIdentityProviderArn,
                    ResourceScope: "ACCOUNT",
                    PathPattern: news.pathPattern,
                    ...(news.pathPrefix === undefined ? {} : { PathPrefix: news.pathPrefix }),
                    ...(news.description === undefined ? {} : { Description: news.description }),
                    ...(news.attestationPolicy === undefined
                      ? {}
                      : { AttestationPolicy: JSON.stringify(news.attestationPolicy) }),
                    Tags,
                  })
            ).pipe(
              // A provider made a moment ago is not yet visible to every call.
              Effect.retry({
                while: (error) => error._tag === "NoSuchEntityException",
                schedule: Schedule.spaced("2 seconds"),
                times: 8,
              }),
              // Another run made it first.
              Effect.catchTag("EntityAlreadyExistsException", () => Effect.void),
            );
            observed = yield* read(arn).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("1 second"),
                until: (found) => found !== undefined,
                times: 10,
              }),
            );
          }

          // A definition's policy is IAM's own; a pattern's is yours to change.
          if (news.definition === undefined) {
            const policy = yield* iam
              .getWorkloadIdentityTemplateAttestationPolicy({ WorkloadIdentityTemplateArn: arn })
              .pipe(
                Effect.map((found) => found.AttestationPolicy as string | undefined),
                Effect.catchTag("NoSuchEntityException", () => Effect.undefined),
              );
            if (!same(news.attestationPolicy, policy)) {
              yield* news.attestationPolicy === undefined
                ? iam
                    .deleteWorkloadIdentityTemplateAttestationPolicy({
                      WorkloadIdentityTemplateArn: arn,
                    })
                    .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void))
                : iam.putWorkloadIdentityTemplateAttestationPolicy({
                    WorkloadIdentityTemplateArn: arn,
                    AttestationPolicy: JSON.stringify(news.attestationPolicy),
                  });
            }
          }

          const { removed, upsert } = diffTags(observed?.tags ?? {}, desiredTags);
          if (upsert.length > 0) {
            yield* iam.tagWorkloadIdentityTemplate({
              WorkloadIdentityTemplateArn: arn,
              Tags: upsert,
            });
          }
          if (removed.length > 0) {
            yield* iam.untagWorkloadIdentityTemplate({
              WorkloadIdentityTemplateArn: arn,
              TagKeys: removed,
            });
          }

          yield* session.note(arn);
          return {
            workloadIdentityTemplateArn: arn,
            name,
            templateId: observed?.templateId ?? "",
            workloadIdentityProviderArn: news.workloadIdentityProviderArn,
            pathPattern: observed?.pathPattern ?? news.pathPattern ?? "",
            pathPrefix: observed?.pathPrefix,
            tags: desiredTags,
          };
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* iam
            .deleteWorkloadIdentityTemplate({
              WorkloadIdentityTemplateArn: output.workloadIdentityTemplateArn,
            })
            .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));
        }),
      };
    }),
  );

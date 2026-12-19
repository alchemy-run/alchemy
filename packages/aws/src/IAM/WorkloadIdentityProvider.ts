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

export interface WorkloadIdentityProviderProps {
  /**
   * Name of the provider: up to 128 letters, digits, periods, hyphens and
   * underscores. If omitted, a unique name is generated. Changing it
   * replaces the provider.
   */
  providerName?: string;
  /**
   * What the provider is for. Changing it replaces the provider.
   */
  description?: string;
  /**
   * How identifiers are written. `"SPIFFE"` identifiers start with
   * `spiffe://` and the trust domain, and their workloads can also get JWT
   * and X.509 credentials to use outside AWS. `"NONE"` identifiers carry no
   * marker, and their workloads get AWS role sessions only. It cannot be
   * changed: a different scheme replaces the provider.
   * @default "SPIFFE"
   */
  scheme?: "SPIFFE" | "NONE";
  /**
   * The naming root of every identifier under a SPIFFE provider, such as
   * `agents.example.com`. No two providers of an account share one, so an
   * account has at most one provider on the default. Changing it replaces
   * the provider.
   * @default `<account id>.aws.internal`
   */
  trustDomain?: string;
  /**
   * Tags on the provider.
   */
  tags?: Record<string, string>;
}

export interface WorkloadIdentityProvider extends Resource<
  "AWS.IAM.WorkloadIdentityProvider",
  WorkloadIdentityProviderProps,
  {
    /** The ARN of the provider: what a policy matches as `aws:OriginIdentity/Issuer`. */
    workloadIdentityProviderArn: string;
    /** The name of the provider. */
    providerName: string;
    /** The stable unique ID of the provider. */
    providerId: string;
    /** How the provider writes identifiers. */
    scheme: string;
    /** The naming root of the provider's identifiers, under the SPIFFE scheme. */
    trustDomain: string | undefined;
    /** The tags on the provider. */
    tags: Record<string, string>;
  },
  never,
  Providers,
  WorkloadIdentityProviderLookup
> {}

/**
 * Props for {@link WorkloadIdentityProvider.lookup}: find a provider this
 * stack doesn't manage, in the ambient account.
 */
export interface WorkloadIdentityProviderLookup {
  /** The name of the existing provider. */
  providerName: string;
}

/** Another provider in the account already has this provider's trust domain. */
export class WorkloadIdentityProviderConflict extends Data.TaggedError(
  "WorkloadIdentityProviderConflict",
)<{ readonly message: string; readonly trustDomain: string }> {}

/**
 * An IAM workload identity provider: the issuer and trust boundary of the
 * identities IAM gives agents and workloads. A workload's identity is added
 * to the role session it already uses. The role still says what it may do;
 * the identity says which workload is doing it, in policies
 * (`aws:OriginIdentity/Subject`) and in CloudTrail.
 *
 * A provider issues nothing by itself. A
 * {@link WorkloadIdentityTemplate} under it names the workloads of one
 * service, and that service (an AgentCore Runtime or Gateway, an EKS Pod
 * Identity association) is pointed at the template.
 *
 * The feature is in preview. A provider has an account scope here; one for
 * a whole organization is created from the management account.
 *
 * ### Creating a provider
 * **Example:** With the account's own trust domain
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const agents = yield* AWS.IAM.WorkloadIdentityProvider("Agents");
 * ```
 *
 * **Example:** With a trust domain of yours
 * ```typescript
 * const agents = yield* AWS.IAM.WorkloadIdentityProvider("Agents", {
 *   trustDomain: "agents.example.com",
 * });
 * ```
 *
 * @resource
 */
export const WorkloadIdentityProvider = Resource<WorkloadIdentityProvider>(
  "AWS.IAM.WorkloadIdentityProvider",
);

export const WorkloadIdentityProviderProvider = () =>
  Provider.effect(
    WorkloadIdentityProvider,
    Effect.gen(function* () {
      const toName = (id: string, props: { providerName?: string } = {}) =>
        props.providerName
          ? Effect.succeed(props.providerName)
          : createPhysicalName({ id, maxLength: 128 });

      const arnOf = (name: string) =>
        Effect.map(
          AWSEnvironment.current,
          ({ accountId, partition }) =>
            `arn:${partition}:iam::${accountId}:workload-identity-provider/${name}`,
        );

      const read = Effect.fn(function* (arn: string) {
        const found = yield* iam
          .getWorkloadIdentityProvider({ WorkloadIdentityProviderArn: arn })
          .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.undefined));
        if (found === undefined) return undefined;
        return {
          workloadIdentityProviderArn: found.Arn,
          providerName: found.ProviderName,
          providerId: found.ProviderId,
          scheme: found.Scheme as string,
          trustDomain: found.WorkloadIdentityDomain,
          tags: toTagRecord(found.Tags),
        } satisfies WorkloadIdentityProvider["Attributes"];
      });

      return {
        stables: ["workloadIdentityProviderArn", "providerName", "providerId"],
        diff: Effect.fn(function* ({ id, olds = {}, news = {}, output }) {
          if (!isResolved(news)) return;
          const name = output?.providerName ?? (yield* toName(id, olds));
          if (news.providerName !== undefined && news.providerName !== name) {
            return { action: "replace" } as const;
          }
          if (
            (news.scheme ?? "SPIFFE") !== (output?.scheme ?? olds.scheme ?? "SPIFFE") ||
            news.description !== olds.description ||
            (news.trustDomain !== undefined &&
              news.trustDomain !== (output?.trustDomain ?? olds.trustDomain))
          ) {
            return { action: "replace" } as const;
          }
        }),
        lookup: Effect.fn(function* ({ providerName }) {
          return yield* read(yield* arnOf(providerName));
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const arn =
            output?.workloadIdentityProviderArn ?? (yield* arnOf(yield* toName(id, olds ?? {})));
          const attrs = yield* read(arn);
          if (attrs === undefined) return undefined;
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news = {}, output, session }) {
          const name = output?.providerName ?? (yield* toName(id, news));
          const arn = output?.workloadIdentityProviderArn ?? (yield* arnOf(name));
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };
          const scheme = news.scheme ?? "SPIFFE";
          const { accountId } = yield* AWSEnvironment.current;

          let observed = yield* read(arn);
          if (observed === undefined) {
            const domain = news.trustDomain ?? `${accountId}.aws.internal`;
            const conflict = yield* iam
              .createWorkloadIdentityProvider({
                ProviderName: name,
                Scheme: scheme,
                ...(news.description === undefined ? {} : { Description: news.description }),
                ...(scheme === "SPIFFE" ? { WorkloadIdentityDomain: domain } : {}),
                ResourceScope: "ACCOUNT",
                Tags: Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value })),
              })
              .pipe(
                Effect.as(false),
                Effect.catchTag("EntityAlreadyExistsException", () => Effect.succeed(true)),
              );
            observed = yield* read(arn);
            // Refused, and nothing under this name: the trust domain is taken.
            // An account's providers each have a trust domain of their own.
            if (observed === undefined && conflict) {
              return yield* new WorkloadIdentityProviderConflict({
                message: `Workload identity provider '${name}' was refused: another provider in this account already has the trust domain '${domain}'. Give this one a trustDomain of its own.`,
                trustDomain: domain,
              });
            }
            // Made a moment ago, it is not yet visible to every call.
            observed ??= yield* read(arn).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("1 second"),
                until: (found) => found !== undefined,
                times: 10,
              }),
            );
          }

          const { removed, upsert } = diffTags(observed?.tags ?? {}, desiredTags);
          if (upsert.length > 0) {
            yield* iam.tagWorkloadIdentityProvider({
              WorkloadIdentityProviderArn: arn,
              Tags: upsert,
            });
          }
          if (removed.length > 0) {
            yield* iam.untagWorkloadIdentityProvider({
              WorkloadIdentityProviderArn: arn,
              TagKeys: removed,
            });
          }

          yield* session.note(arn);
          return {
            workloadIdentityProviderArn: arn,
            providerName: name,
            providerId: observed?.providerId ?? "",
            scheme: observed?.scheme ?? news.scheme ?? "SPIFFE",
            trustDomain: observed?.trustDomain,
            tags: desiredTags,
          };
        }),
        delete: Effect.fn(function* ({ output }) {
          const arn = output.workloadIdentityProviderArn;
          const deleting = yield* iam
            .deleteWorkloadIdentityProvider({ WorkloadIdentityProviderArn: arn })
            .pipe(
              // A template that is still being deleted holds its provider for a moment.
              Effect.retry({
                while: (error) => error._tag === "DeleteConflictException",
                schedule: Schedule.spaced("3 seconds"),
                times: 10,
              }),
              Effect.catchTag("NoSuchEntityException", () => Effect.undefined),
            );
          // Deletion finishes in the background, and the name is held until
          // it does: a provider made under it before then is refused.
          if (deleting?.DeletionTaskId !== undefined) {
            yield* iam
              .getWorkloadIdentityProviderDeletionStatus({
                DeletionTaskId: deleting.DeletionTaskId,
              })
              .pipe(
                Effect.map((task) => task.Status as string),
                // A task that is no longer known has finished.
                Effect.catchTag("NoSuchEntityException", () => Effect.succeed("SUCCEEDED")),
                Effect.repeat({
                  schedule: Schedule.spaced("2 seconds"),
                  until: (status) => status === "SUCCEEDED" || status === "FAILED",
                  times: 30,
                }),
              );
          }
        }),
      };
    }),
  );

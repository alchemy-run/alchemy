import * as Api from "@distilled.cloud/depot/projects";
import { none } from "@distilled.cloud/depot/Retry";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { occupiedReplacement, ProviderConflict, requireResource } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export type TrustSource =
  | { provider: "github"; owner: string; repository: string; allowPublicPullRequests?: boolean }
  | { provider: "gitlab"; namespaceId: string; projectId: string; protectedRefsOnly?: boolean }
  | { provider: "circleci"; organizationUuid: string; projectUuid: string }
  | { provider: "buildkite"; organizationSlug: string; pipelineSlug: string };

export interface TrustPolicyProps {
  /** Container build project that should accept the identity. */
  projectId: string;
  /** CI provider and exact repository or pipeline identity to trust. */
  source: TrustSource;
}

export type TrustPolicy = Resource<
  "Depot.Build.TrustPolicy",
  TrustPolicyProps,
  Api.TrustPolicy & { projectId: string },
  never,
  Providers,
  TrustPolicyProps
>;

const sourceKey = (source: TrustSource) => {
  switch (source.provider) {
    case "github":
      return JSON.stringify([
        source.provider,
        source.owner.toLowerCase(),
        source.repository.toLowerCase(),
      ]);
    case "gitlab":
      return JSON.stringify([source.provider, source.namespaceId, source.projectId]);
    case "circleci":
      return JSON.stringify([source.provider, source.organizationUuid, source.projectUuid]);
    case "buildkite":
      return JSON.stringify([source.provider, source.organizationSlug, source.pipelineSlug]);
  }
};

const matches = (source: TrustSource, policy: Api.TrustPolicy) => {
  switch (source.provider) {
    case "github":
      return (
        policy.github?.repositoryOwner?.toLowerCase() === source.owner.toLowerCase() &&
        policy.github?.repository?.toLowerCase() === source.repository.toLowerCase()
      );
    case "gitlab":
      return (
        policy.gitlab?.namespaceId === source.namespaceId &&
        policy.gitlab?.projectId === source.projectId
      );
    case "circleci":
      return (
        policy.circleci?.organizationUuid === source.organizationUuid &&
        policy.circleci?.projectUuid === source.projectUuid
      );
    case "buildkite":
      return (
        policy.buildkite?.organizationSlug === source.organizationSlug &&
        policy.buildkite?.pipelineSlug === source.pipelineSlug
      );
  }
};

const createSource = (source: TrustSource): Omit<Api.AddTrustPolicyRequest, "projectId"> => {
  switch (source.provider) {
    case "github":
      return {
        github: {
          repositoryOwner: source.owner,
          repository: source.repository,
          allowPublicPullRequests: source.allowPublicPullRequests ?? false,
        },
      };
    case "gitlab":
      return {
        gitlab: {
          namespaceId: source.namespaceId,
          projectId: source.projectId,
          protectedRefsOnly: source.protectedRefsOnly ?? false,
        },
      };
    case "circleci":
      return {
        circleci: { organizationUuid: source.organizationUuid, projectUuid: source.projectUuid },
      };
    case "buildkite":
      return {
        buildkite: { organizationSlug: source.organizationSlug, pipelineSlug: source.pipelineSlug },
      };
  }
};

/**
 * Allows a CI job to access a Depot build project with an OIDC token.
 * The job must request an identity token from its CI provider.
 *
 * ### GitHub Actions
 * **Example:** Authorize a GitHub repository
 * ```typescript
 * yield* Depot.Build.TrustPolicy("GitHub", {
 *   projectId: project.projectId,
 *   source: { provider: "github", owner: "owner", repository: "app" },
 * });
 * ```
 *
 * @resource
 * @product Container Builds
 */
export const TrustPolicy = Resource<TrustPolicy>("Depot.Build.TrustPolicy");

export const TrustPolicyProvider = () =>
  Provider.effect(
    TrustPolicy,
    Effect.gen(function* () {
      const add = yield* Api.addTrustPolicy;
      const update = yield* Api.updateTrustPolicy;
      const remove = yield* Api.removeTrustPolicy;

      const find = (props: TrustPolicyProps) =>
        Api.listTrustPolicies.items({ projectId: props.projectId }).pipe(
          Stream.filter((policy) => matches(props.source, policy)),
          Stream.runHead,
          Effect.map(Option.map((policy) => ({ ...policy, projectId: props.projectId }))),
          Effect.map(Option.getOrUndefined),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );

      return {
        stables: ["trustPolicyId", "projectId"],
        replacementIdentity: "trustPolicyId",
        lookup: find,
        diff: Effect.fn(function* ({ olds, news }) {
          if (!("projectId" in news) || !isResolved(news.projectId))
            return { action: "replace", deleteFirst: true } as const;
          if (news.projectId !== olds.projectId)
            return { action: "replace", deleteFirst: false } as const;
          if (!("provider" in news.source))
            return { action: "replace", deleteFirst: true } as const;
          const identity = {
            ...news.source,
            allowPublicPullRequests: undefined,
            protectedRefsOnly: undefined,
          };
          if (!isResolved<TrustSource>(identity))
            return { action: "replace", deleteFirst: true } as const;
          if (sourceKey(olds.source) !== sourceKey(identity))
            return { action: "replace", deleteFirst: false } as const;
        }),
        read: Effect.fn(function* ({ olds, output, previous, deleteFirst }) {
          const current = yield* find(olds);
          if (current && current.trustPolicyId !== (output ?? previous)?.trustPolicyId) {
            if (deleteFirst) return yield* occupiedReplacement("trust policy");
            return Unowned(current);
          }
          return current;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const { projectId, source } = news;
          if (output && (output.projectId !== projectId || !matches(source, output)))
            return yield* new ProviderConflict({ resource: "trust policy" });
          const current = yield* find(news);
          if (current && current.trustPolicyId === output?.trustPolicyId) {
            const settings =
              source.provider === "github" &&
              (source.allowPublicPullRequests ?? false) !==
                (current.github?.allowPublicPullRequests ?? false)
                ? { allowPublicPullRequests: source.allowPublicPullRequests ?? false }
                : source.provider === "gitlab" &&
                    (source.protectedRefsOnly ?? false) !==
                      (current.gitlab?.protectedRefsOnly ?? false)
                  ? { protectedRefsOnly: source.protectedRefsOnly ?? false }
                  : undefined;
            if (!settings) return current;
            const response = yield* update({
              projectId,
              trustPolicyId: current.trustPolicyId,
              ...settings,
            });
            const policy = yield* requireResource(response.trustPolicy, "UpdateTrustPolicy");
            return { ...policy, projectId };
          }
          if (current) return yield* new ProviderConflict({ resource: "trust policy" });
          const response = yield* add({ projectId, ...createSource(source) }).pipe(none);
          const policy = yield* requireResource(response.trustPolicy, "AddTrustPolicy");
          return { ...policy, projectId };
        }),
        delete: ({ output }) =>
          remove({ projectId: output.projectId, trustPolicyId: output.trustPolicyId }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );

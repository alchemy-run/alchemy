import * as Api from "@distilled.cloud/depot/network-policies";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { ProviderConflict, requireResource } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface AssignmentScope {
  /** Workload that receives the profile. */
  product: Api.NetworkProduct;
  /** Forge hosting the repository for a CI override. */
  forge?: Api.NetworkForge;
  /** Repository for a CI override, in owner/repository form. */
  repository?: string;
  /** Workflow path for a workflow-specific CI override. */
  workflow?: string;
  /** Agent ID for a managed agent or review agent override. */
  agentId?: string;
  /** Project ID for a container build override. */
  projectId?: string;
}

export interface AssignmentProps extends AssignmentScope {
  /** Active network profile to assign to the workload. */
  profileId: string;
}

export type Assignment = Resource<
  "Depot.Network.Assignment",
  AssignmentProps,
  Api.NetworkProfileAssignment,
  never,
  Providers,
  AssignmentScope
>;

const scopeKey = (scope: AssignmentScope) =>
  JSON.stringify([
    scope.product,
    scope.forge ?? "NETWORK_FORGE_UNSPECIFIED",
    scope.repository?.toLowerCase() ?? "",
    scope.workflow ?? "",
    scope.agentId ?? "",
    scope.projectId ?? "",
  ]);

const resolvedScopeKey = (props: Input<AssignmentProps>) => {
  if (!props || !("product" in props)) return;
  const { profileId: _, ...scope } = props;
  if (isResolved<AssignmentScope>(scope)) return scopeKey(scope);
};

/**
 * Installs a Depot network profile at the scope of a product or workload.
 * Set the project, repository, workflow, or agent scope where applicable.
 * Manage each scope from one stack and stage.
 *
 * ### Assigning a build policy
 * **Example:** Isolate the assignment to one project
 * ```typescript
 * yield* Depot.Network.Assignment("BuilderEgress", {
 *   product: "NETWORK_PRODUCT_CONTAINER_BUILDS",
 *   profileId: profile.profileId,
 *   projectId: project.projectId,
 * });
 * ```
 *
 * @resource
 * @product Network Policies
 */
export const Assignment = Resource<Assignment>("Depot.Network.Assignment");

export const AssignmentProvider = () =>
  Provider.effect(
    Assignment,
    Effect.gen(function* () {
      const list = yield* Api.listAssignments;
      const set = yield* Api.setAssignment;
      const remove = yield* Api.deleteAssignment;
      const find = (scope: AssignmentScope) =>
        list({ product: scope.product }).pipe(
          Effect.map(({ assignments }) =>
            assignments.find((assignment) => scopeKey(assignment) === scopeKey(scope)),
          ),
        );
      return {
        stables: ["assignmentId"],
        uniqueKey: resolvedScopeKey,
        replacementIdentity: "assignmentId",
        nuke: { dependsOn: ["Depot.Network.Profile", "Depot.Build.Project"] },
        list: () => list({}).pipe(Effect.map(({ assignments }) => assignments)),
        lookup: find,
        diff: Effect.fn(function* ({ olds, news }) {
          if (scopeKey(olds) !== resolvedScopeKey(news))
            return { action: "replace", deleteFirst: false } as const;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          const current = yield* find(olds);
          return current && current.assignmentId !== (output ?? previous)?.assignmentId
            ? Unowned(current)
            : current;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          if (output && scopeKey(output) !== scopeKey(news))
            return yield* new ProviderConflict({ resource: "network assignment" });
          const current = yield* find(news);
          if (current && current.assignmentId !== output?.assignmentId) {
            return yield* new ProviderConflict({ resource: "network assignment" });
          }
          if (current?.profileId === news.profileId) return current;
          const response = yield* set(news);
          return yield* requireResource(response.assignment, "SetAssignment");
        }),
        delete: ({ output }) =>
          remove({ assignmentId: output.assignmentId }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );

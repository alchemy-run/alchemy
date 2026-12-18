import * as edge from "@distilled.cloud/azure/edge";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  collectAll,
  desiredTags,
  ensureRegistered,
  hasAnyAlchemyTag,
  ignoreNotFound,
  isOwned,
  orUndefinedIfNotFound,
  resourceGroupOf,
  tagsDiffer,
  userTags,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import { EDGE_WAIT, edgeState, sameJson } from "./EdgeShared.ts";

export interface SolutionTemplateProps {
  /**
   * Resource group the solution template is created in. Changing it replaces the solution template.
   * @default the stack's resource group
   */
  resourceGroup: string;
  /**
   * Name of the solution template. If omitted, a unique name is generated from the
   * app, stage, and logical ID. Changing it replaces the solution template.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Azure location of the solution template. Workload orchestration is available in
   * `eastus` and `eastus2`. Changing it replaces the solution template.
   * @default the `Azure.Location` layer, else the profile location, else `eastus`
   */
  location?: string;
  /** Description of the solution template. */
  description: string;
  /**
   * Capabilities the solution needs from a target. Each must be declared
   * on the subscription's context.
   */
  capabilities: string[];
  /**
   * Whether the template can be deployed.
   * @default "active"
   */
  state?: "active" | "inactive";
  /**
   * Whether solution versions go through external validation before they
   * can be deployed.
   * @default false
   */
  enableExternalValidation?: boolean;
  /**
   * User tags. Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`) are merged in automatically.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface SolutionTemplate extends Resource<
  "Azure.Edge.SolutionTemplate",
  SolutionTemplateProps,
  {
    /** Name of the solution template. */
    solutionTemplateName: string;
    /** Resource group that holds the solution template. */
    resourceGroup: string;
    /** ARM resource ID of the solution template. */
    solutionTemplateId: string;
    /** Location of the solution template. */
    location: string;
    /** Description of the solution template. */
    description: string;
    /** System-generated unique identifier of the solution template. */
    uniqueIdentifier: string | undefined;
    /** Latest version of the solution template, if any. */
    latestVersion: string | undefined;
    /** Capabilities the solution needs from a target. */
    capabilities: string[];
    /** Whether the template can be deployed. */
    state: string | undefined;
    /** Whether external validation is enabled. */
    enableExternalValidation: boolean;
    /** User tags (Alchemy ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * An Azure Arc workload orchestration solution template
 * (`Microsoft.Edge/solutionTemplates`). A solution template describes an
 * application (Helm chart plus configuration schema) that can be deployed
 * to targets offering the template's capabilities. The chart and YAML
 * live in immutable `Azure.Edge.SolutionTemplateVersion` children. See the
 * [workload orchestration overview](https://learn.microsoft.com/azure/azure-arc/workload-orchestration/overview).
 *
 * :::caution
 * Every capability must be declared on the subscription's
 * `Azure.Edge.Context`.
 * :::
 *
 * :::caution
 * Changing `resourceGroup`, `name`, or `location` replaces the solution
 * template and its versions.
 * :::
 *
 * ### Creating a Solution Template
 * **Example:** Solution template for a context capability
 * ```typescript
 * const context = yield* Azure.Edge.Context("context", {
 *   capabilities: [{ name: "soap", description: "Soap production" }],
 *   hierarchies: [{ name: "country", description: "Country" }],
 * });
 * const app = yield* Azure.Edge.SolutionTemplate("app", {
 *   description: "Price detector",
 *   capabilities: [context.capabilities[0]!.name],
 * });
 * ```
 *
 * **Example:** Inactive template
 * ```typescript
 * const app = yield* Azure.Edge.SolutionTemplate("app", {
 *   description: "Price detector",
 *   capabilities: ["soap"],
 *   state: "inactive",
 * });
 * ```
 *
 * @resource
 */
export const SolutionTemplate = GroupedResource<SolutionTemplate>("Azure.Edge.SolutionTemplate");

const getSolutionTemplate = (
  subscriptionId: string,
  resourceGroupName: string,
  solutionTemplateName: string,
) =>
  orUndefinedIfNotFound(
    edge.GetSolutionTemplate({
      subscriptionId,
      resourceGroupName,
      solutionTemplateName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  name: string,
  solutionTemplate: edge.GetSolutionTemplateResponse,
): SolutionTemplate["Attributes"] => ({
  solutionTemplateName: name,
  resourceGroup,
  solutionTemplateId: solutionTemplate.id ?? "",
  location: solutionTemplate.location,
  description: solutionTemplate.properties?.description ?? "",
  uniqueIdentifier: solutionTemplate.properties?.uniqueIdentifier,
  latestVersion: solutionTemplate.properties?.latestVersion,
  capabilities: [...(solutionTemplate.properties?.capabilities ?? [])],
  state: solutionTemplate.properties?.state,
  enableExternalValidation: solutionTemplate.properties?.enableExternalValidation ?? false,
  tags: userTags(solutionTemplate.tags),
});

const solutionTemplateName = (id: string) => createPhysicalName({ id, maxLength: 61 });

export const SolutionTemplateProvider = () =>
  Provider.succeed(SolutionTemplate, {
    stables: ["solutionTemplateName", "resourceGroup", "solutionTemplateId", "location"],

    list: Effect.fn(function* () {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const page = yield* collectAll(edge.ListSolutionTemplateBySubscription, { subscriptionId });
      return page.value.flatMap((solutionTemplate) => {
        const group = resourceGroupOf(solutionTemplate.id);
        return hasAnyAlchemyTag(solutionTemplate.tags) &&
          group !== undefined &&
          solutionTemplate.name !== undefined
          ? [toAttrs(group, solutionTemplate.name, solutionTemplate)]
          : [];
      });
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup", "location"]);
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        (news.name !== undefined &&
          news.name.toLowerCase() !== output.solutionTemplateName.toLowerCase()) ||
        (news.location !== undefined &&
          news.location.toLowerCase() !== output.location.toLowerCase())
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      if (resourceGroup === undefined) return undefined;
      const name = output?.solutionTemplateName ?? olds?.name ?? (yield* solutionTemplateName(id));
      const observed = yield* getSolutionTemplate(subscriptionId, resourceGroup, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, name, observed);
      return (yield* isOwned(id, observed.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* AzureEnvironment.current;
      const { subscriptionId } = env;
      yield* ensureRegistered(subscriptionId, "Microsoft.Edge");
      const resourceGroup = news.resourceGroup;
      const name = news.name ?? output?.solutionTemplateName ?? (yield* solutionTemplateName(id));
      const tags = yield* desiredTags(id, news.tags);
      const get = getSolutionTemplate(subscriptionId, resourceGroup, name);

      // Observe.
      const observed = yield* get;

      const desired = {
        description: news.description,
        capabilities: news.capabilities,
        state: news.state ?? "active",
        enableExternalValidation: news.enableExternalValidation ?? false,
      };

      // Ensure.
      if (observed === undefined) {
        yield* edge
          .SolutionTemplatesCreateOrUpdate({
            subscriptionId,
            resourceGroupName: resourceGroup,
            solutionTemplateName: name,
            location: news.location ?? output?.location ?? env.location,
            tags,
            properties: desired,
          })
          .pipe(
            // The capability check lags a just-created or updated context.
            Effect.retry({
              while: (e) => e._tag === "EdgeContextCapabilityMissing",
              schedule: Schedule.spaced("5 seconds"),
              times: 24,
            }),
          );
      } else {
        // Sync: PATCH only the observed deltas.
        const props = observed.properties;
        const delta: edge.SolutionTemplateUpdateProperties = {
          ...(props?.description !== desired.description
            ? { description: desired.description }
            : {}),
          ...(!sameJson(props?.capabilities, desired.capabilities)
            ? { capabilities: desired.capabilities }
            : {}),
          ...((props?.state ?? "active") !== desired.state ? { state: desired.state } : {}),
          ...((props?.enableExternalValidation ?? false) !== desired.enableExternalValidation
            ? { enableExternalValidation: desired.enableExternalValidation }
            : {}),
        };
        const tagsChanged = tagsDiffer(observed.tags, tags);
        if (tagsChanged || Object.keys(delta).length > 0) {
          yield* edge
            .UpdateSolutionTemplate({
              subscriptionId,
              resourceGroupName: resourceGroup,
              solutionTemplateName: name,
              ...(tagsChanged ? { tags } : {}),
              properties: delta,
            })
            .pipe(
              // The capability check lags a just-updated context.
              Effect.retry({
                while: (e) => e._tag === "EdgeContextCapabilityMissing",
                schedule: Schedule.spaced("5 seconds"),
                times: 24,
              }),
            );
        }
      }

      const fresh = yield* waitForProvisioned(
        `edge solution template ${name}`,
        get,
        edgeState,
        EDGE_WAIT,
      );
      return toAttrs(resourceGroup, name, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        edge.DeleteSolutionTemplate({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          solutionTemplateName: output.solutionTemplateName,
        }),
      );
      yield* waitUntilGone(
        `edge solution template ${output.solutionTemplateName}`,
        getSolutionTemplate(subscriptionId, output.resourceGroup, output.solutionTemplateName),
        EDGE_WAIT,
      );
    }),

    nuke: { dependsOn: ["Azure.Resources.ResourceGroup"] },
  });

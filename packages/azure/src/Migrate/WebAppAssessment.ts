import * as migrate from "@distilled.cloud/azure/migrate";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  ensureRegistered,
  ignoreNotFound,
  orUndefinedIfNotFound,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import { getAssessmentProject } from "./AssessmentProject.ts";
import { migrateName, ownedByStage, settingsDiffer } from "./Common.ts";

/** Settings of an web app assessment (target location, pricing, sizing). */
export type WebAppAssessmentSettings = Omit<
  migrate.WebAppAssessmentV2PropertiesInput,
  "provisioningState"
>;

export interface WebAppAssessmentProps {
  /** Resource group of the assessment project. Changing it replaces the assessment. */
  resourceGroup: string;
  /** Assessment project of the group. Changing it replaces the assessment. */
  assessmentProject: string;
  /** Group of machines to assess. Changing it replaces the assessment. */
  group: string;
  /**
   * Name of the assessment. If omitted, a unique name is generated from the
   * app, stage, and logical ID. Changing it replaces the assessment.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Assessment settings. Changing any of them re-computes the assessment
   * in place. Fields left out take the service defaults.
   * @default {} (service defaults)
   */
  settings?: WebAppAssessmentSettings;
}

export interface WebAppAssessment extends Resource<
  "Azure.Migrate.WebAppAssessment",
  WebAppAssessmentProps,
  {
    /** Name of the assessment. */
    assessmentName: string;
    /** Group the assessment evaluates. */
    group: string;
    /** Assessment project of the group. */
    assessmentProject: string;
    /** Resource group of the assessment project. */
    resourceGroup: string;
    /** ARM resource ID of the assessment. */
    assessmentId: string;
    /** Computation status of the assessment (e.g. `Completed`, `Invalid`). */
    status: string | undefined;
  },
  never,
  Providers
> {}

/**
 * An Azure Migrate web app assessment
 * (`Microsoft.Migrate/assessmentProjects/groups/webAppAssessments`) — computes
 * Azure App Service readiness and cost for the group's web applications.
 *
 * See the [Azure documentation](https://learn.microsoft.com/azure/migrate/how-to-create-azure-app-service-assessment).
 *
 * The group must contain discovered or imported machines that support this
 * assessment type; Azure rejects an assessment of an empty group with
 * `MigrateAssessmentTypeNotSupported`. Assessments cannot be tagged;
 * Alchemy treats an assessment as owned when its assessment project
 * carries this stack's and stage's ownership tags.
 *
 * :::caution
 * Changing `resourceGroup`, `assessmentProject`, `group`, or `name` replaces
 * the assessment.
 * :::
 *
 * ### Assessing a Group
 * **Example:** web app assessment
 * ```typescript
 * const project = yield* Azure.Migrate.AssessmentProject("assess", {
 *   location: "centralus",
 * });
 * const machines = yield* Azure.Migrate.Group("web-tier", {
 *   assessmentProject: project.projectName,
 * });
 * const assessment = yield* Azure.Migrate.WebAppAssessment("assessment", {
 *   assessmentProject: project.projectName,
 *   group: machines.groupName,
 *   settings: {
 *     azureLocation: "centralus",
 *     currency: "USD",
 *     sizingCriterion: "PerformanceBased",
 *     assessmentType: "WebAppAssessment",
 *   },
 * });
 * ```
 *
 * @resource
 */
export const WebAppAssessment = GroupedResource<WebAppAssessment>("Azure.Migrate.WebAppAssessment");

const getWebAppAssessment = (
  subscriptionId: string,
  resourceGroupName: string,
  projectName: string,
  groupName: string,
  assessmentName: string,
) =>
  orUndefinedIfNotFound(
    migrate.GetWebAppAssessmentV2Operation({
      subscriptionId,
      resourceGroupName,
      projectName,
      groupName,
      assessmentName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  assessmentProject: string,
  group: string,
  name: string,
  assessment: migrate.GetWebAppAssessmentV2OperationResponse,
): WebAppAssessment["Attributes"] => ({
  assessmentName: name,
  group,
  assessmentProject,
  resourceGroup,
  assessmentId: assessment.id ?? "",
  status: assessment.properties?.status ?? undefined,
});

export const WebAppAssessmentProvider = () =>
  Provider.succeed(WebAppAssessment, {
    stables: ["assessmentName", "group", "assessmentProject", "resourceGroup", "assessmentId"],

    // Assessments live inside an assessment project; nuke removes them with it.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        news.assessmentProject.toLowerCase() !== output.assessmentProject.toLowerCase() ||
        news.group.toLowerCase() !== output.group.toLowerCase() ||
        (news.name !== undefined && news.name.toLowerCase() !== output.assessmentName.toLowerCase())
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const project = output?.assessmentProject ?? olds?.assessmentProject;
      const group = output?.group ?? olds?.group;
      if (resourceGroup === undefined || project === undefined || group === undefined) {
        return undefined;
      }
      const name = output?.assessmentName ?? olds?.name ?? (yield* migrateName(id));
      const observed = yield* getWebAppAssessment(
        subscriptionId,
        resourceGroup,
        project,
        group,
        name,
      );
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, project, group, name, observed);
      const parent = yield* getAssessmentProject(subscriptionId, resourceGroup, project);
      return (yield* ownedByStage(parent?.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.Migrate");
      const { resourceGroup, assessmentProject, group } = news;
      const name = news.name ?? output?.assessmentName ?? (yield* migrateName(id));
      const settings = news.settings ?? {};
      const get = getWebAppAssessment(
        subscriptionId,
        resourceGroup,
        assessmentProject,
        group,
        name,
      );

      // Observe.
      const observed = yield* get;

      // Ensure + sync: the PUT creates the assessment or re-computes it with
      // the new settings.
      if (observed === undefined || settingsDiffer(settings, observed.properties)) {
        yield* migrate.CreateWebAppAssessmentV2Operation({
          subscriptionId,
          resourceGroupName: resourceGroup,
          projectName: assessmentProject,
          groupName: group,
          assessmentName: name,
          properties: settings,
        });
      }

      const fresh = yield* waitForProvisioned(
        `web app assessment ${name}`,
        get,
        (assessment) => assessment.properties?.provisioningState,
      );
      return toAttrs(resourceGroup, assessmentProject, group, name, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        migrate.DeleteWebAppAssessmentV2Operation({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          projectName: output.assessmentProject,
          groupName: output.group,
          assessmentName: output.assessmentName,
        }),
      );
      yield* waitUntilGone(
        `web app assessment ${output.assessmentName}`,
        getWebAppAssessment(
          subscriptionId,
          output.resourceGroup,
          output.assessmentProject,
          output.group,
          output.assessmentName,
        ),
      );
    }),
  });

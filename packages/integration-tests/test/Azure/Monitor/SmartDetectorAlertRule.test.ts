import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as alertsmanagement from "@distilled.cloud/azure/alertsmanagement";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Azure.providers() });

const LOCATION = "eastus";

const getRule = (resourceGroupName: string, alertRuleName: string) =>
  Effect.gen(function* () {
    const { subscriptionId } = yield* Azure.AzureEnvironment.current;
    return yield* alertsmanagement.GetSmartDetectorAlertRule({
      subscriptionId,
      resourceGroupName,
      alertRuleName,
    });
  });

const ruleGone = (resourceGroupName: string, ruleName: string) =>
  getRule(resourceGroupName, ruleName).pipe(
    Effect.as("found" as const),
    Effect.catchTag(["ResourceNotFound", "ResourceGroupNotFound", "NotFound"], () =>
      Effect.succeed("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (status) => status === "gone",
      times: 20,
    }),
  );

interface RuleProps {
  name?: string;
  severity: Azure.Monitor.SmartDetectorSeverity;
  state: "Enabled" | "Disabled";
  description: string;
  tags: Record<string, string>;
}

const program = (rule?: RuleProps) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", {
      location: LOCATION,
    });
    const logs = yield* Azure.LogAnalytics.Workspace("Logs", {
      resourceGroup: group.resourceGroupName,
      location: LOCATION,
    });
    const insights = yield* Azure.ApplicationInsights.Component("Insights", {
      resourceGroup: group.resourceGroupName,
      location: LOCATION,
      workspace: logs.workspaceId,
    });
    const actions = yield* Azure.Monitor.ActionGroup("Actions", {
      resourceGroup: group.resourceGroupName,
      shortName: "alchemy",
    });
    if (rule === undefined) return { group, insights, actions };
    const detector = yield* Azure.Monitor.SmartDetectorAlertRule("Failures", {
      resourceGroup: group.resourceGroupName,
      name: rule.name,
      detector: { id: "FailureAnomaliesDetector" },
      scopes: [insights.componentId],
      severity: rule.severity,
      state: rule.state,
      frequency: "PT1M",
      description: rule.description,
      actionGroups: { groupIds: [actions.actionGroupId] },
      tags: rule.tags,
    });
    return { group, insights, actions, detector };
  });

// Free: smart detection rules carry no charge, the action group has no
// receivers, and the workspace-based App Insights component bills only
// ingestion (none). ~3 minutes.
test.provider(
  "create, update, replace, and delete a smart detector alert rule",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const base = yield* stack.deploy(program());
      const rg = base.group.resourceGroupName;
      const componentId = base.insights.componentId;
      const actionGroupId = base.actions.actionGroupId;
      const props = {
        severity: "Sev3",
        state: "Enabled",
        description: "first",
        tags: { env: "test" },
      } satisfies RuleProps;

      const created = yield* stack.deploy(program(props));
      const first = created.detector!;
      expect(first.ruleId).toMatch(/smartDetectorAlertRules/i);
      expect(first.detectorId).toEqual("FailureAnomaliesDetector");
      const observed = yield* getRule(rg, first.ruleName);
      expect(observed.properties?.severity).toEqual("Sev3");
      expect(observed.properties?.state).toEqual("Enabled");
      expect(observed.properties?.description).toEqual("first");
      expect(observed.properties?.scope[0]?.toLowerCase()).toEqual(componentId.toLowerCase());
      expect(observed.properties?.actionGroups.groupIds[0]?.toLowerCase()).toEqual(
        actionGroupId.toLowerCase(),
      );
      expect(observed.tags?.env).toEqual("test");
      expect(observed.tags?.["alchemy::id"]).toEqual("Failures");

      // In-place update: severity, state, description, tags.
      const updated = yield* stack.deploy(
        program({
          ...props,
          severity: "Sev1",
          state: "Disabled",
          description: "second",
          tags: { env: "prod" },
        }),
      );
      expect(updated.detector!.ruleId).toEqual(first.ruleId);
      const reobserved = yield* getRule(rg, first.ruleName);
      expect(reobserved.properties?.severity).toEqual("Sev1");
      expect(reobserved.properties?.state).toEqual("Disabled");
      expect(reobserved.properties?.description).toEqual("second");
      expect(reobserved.tags?.env).toEqual("prod");

      // Renaming replaces the rule.
      const renamed = yield* stack.deploy(program({ ...props, name: "alchemy-sdar-renamed" }));
      expect(renamed.detector!.ruleName).toEqual("alchemy-sdar-renamed");
      const replaced = yield* getRule(rg, "alchemy-sdar-renamed");
      expect(replaced.properties?.severity).toEqual("Sev3");
      expect(yield* ruleGone(rg, first.ruleName)).toEqual("gone");

      // Removing the rule deletes it.
      yield* stack.deploy(program());
      expect(yield* ruleGone(rg, "alchemy-sdar-renamed")).toEqual("gone");

      yield* stack.destroy();
    }),
  {
    tags: ["provider:azure", "provider:azure:monitor", "live"],
    timeout: 900_000,
  },
);

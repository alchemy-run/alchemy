import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as applicationinsights from "@distilled.cloud/azure/applicationinsights";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Azure.providers() });

const LOCATION = "eastus";

const getComponent = (resourceGroupName: string, resourceName: string) =>
  Effect.gen(function* () {
    const { subscriptionId } = yield* Azure.AzureEnvironment.current;
    return yield* applicationinsights.GetComponent({
      subscriptionId,
      resourceGroupName,
      resourceName,
    });
  });

const componentGone = (resourceGroupName: string, resourceName: string) =>
  getComponent(resourceGroupName, resourceName).pipe(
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

interface ComponentProps {
  name?: string;
  retentionInDays?: number;
  samplingPercentage?: number;
  tags: Record<string, string>;
}

const program = (props?: ComponentProps) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", { location: LOCATION });
    const logs = yield* Azure.LogAnalytics.Workspace("Logs", {
      resourceGroup: group.resourceGroupName,
      location: LOCATION,
    });
    if (props === undefined) return { group, logs };
    const insights = yield* Azure.ApplicationInsights.Component("Insights", {
      resourceGroup: group.resourceGroupName,
      location: LOCATION,
      name: props.name,
      workspace: logs.workspaceId,
      retentionInDays: props.retentionInDays,
      samplingPercentage: props.samplingPercentage,
      tags: props.tags,
    });
    return { group, logs, insights };
  });

// Free: a workspace-based component bills only ingestion, and none is sent.
// ~3 minutes.
test.provider(
  "create, update, replace, and delete an Application Insights component",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(program({ tags: { env: "test" } }));
      const rg = created.group.resourceGroupName;
      const first = created.insights!;
      expect(first.componentId).toMatch(/components/i);
      expect(first.appId).not.toEqual("");
      expect(first.instrumentationKey).not.toEqual("");
      expect(Redacted.value(first.connectionString)).toContain(
        `InstrumentationKey=${first.instrumentationKey}`,
      );
      expect(first.workspace.toLowerCase()).toEqual(created.logs.workspaceId.toLowerCase());
      const observed = yield* getComponent(rg, first.componentName);
      expect(observed.properties?.RetentionInDays).toEqual(90);
      expect(observed.tags?.env).toEqual("test");
      expect(observed.tags?.["alchemy::id"]).toEqual("Insights");

      // Redeploying unchanged plans no update.
      const plan = yield* stack.plan(program({ tags: { env: "test" } }));
      expect(plan.resources.Insights?.action).toEqual("noop");

      // In-place update keeps the instrumentation key.
      const updated = yield* stack.deploy(
        program({ retentionInDays: 30, samplingPercentage: 50, tags: { env: "prod" } }),
      );
      expect(updated.insights!.componentId).toEqual(first.componentId);
      expect(updated.insights!.instrumentationKey).toEqual(first.instrumentationKey);
      const reobserved = yield* getComponent(rg, first.componentName);
      expect(reobserved.properties?.RetentionInDays).toEqual(30);
      expect(reobserved.properties?.SamplingPercentage).toEqual(50);
      expect(reobserved.tags?.env).toEqual("prod");

      // Renaming replaces the component.
      const renamed = yield* stack.deploy(program({ name: "alchemy-ai-renamed", tags: {} }));
      expect(renamed.insights!.componentName).toEqual("alchemy-ai-renamed");
      expect(renamed.insights!.instrumentationKey).not.toEqual(first.instrumentationKey);
      expect(yield* componentGone(rg, first.componentName)).toEqual("gone");

      // Removing it deletes it.
      yield* stack.deploy(program());
      expect(yield* componentGone(rg, "alchemy-ai-renamed")).toEqual("gone");

      yield* stack.destroy();
    }),
  {
    tags: ["provider:azure", "provider:azure:applicationinsights", "live"],
    timeout: 600_000,
  },
);

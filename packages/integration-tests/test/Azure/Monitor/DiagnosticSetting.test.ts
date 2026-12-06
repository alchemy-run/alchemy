import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as monitor from "@distilled.cloud/azure/monitor";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Azure.providers() });

const LOCATION = "eastus";

const uriOf = (armId: string) => armId.replace(/^\/+/, "");

const getSetting = (resource: string, name: string) =>
  monitor.GetDiagnosticSettings({ resourceUri: uriOf(resource), name });

const settingGone = (resource: string, name: string) =>
  getSetting(resource, name).pipe(
    Effect.as("found" as const),
    Effect.catchTag(["ResourceNotFound", "NotFound"], () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (status) => status === "gone",
      times: 20,
    }),
  );

interface SettingProps {
  name?: string;
  logs?: Azure.Monitor.DiagnosticLogSetting[];
  metrics?: Azure.Monitor.DiagnosticMetricSetting[];
}

/** The workspace exports its own audit logs and metrics into itself. */
const program = (props?: SettingProps) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", { location: LOCATION });
    const logs = yield* Azure.LogAnalytics.Workspace("Logs", {
      resourceGroup: group.resourceGroupName,
      location: LOCATION,
    });
    if (props === undefined) return { logs };
    const setting = yield* Azure.Monitor.DiagnosticSetting("LogsAudit", {
      resource: logs.workspaceId,
      name: props.name,
      workspace: logs.workspaceId,
      logs: props.logs,
      metrics: props.metrics,
    });
    return { logs, setting };
  });

// Free apart from ingestion of the workspace's own audit logs (none in the
// test window). ~3 minutes.
test.provider(
  "create, update, replace, and delete a diagnostic setting",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(program({}));
      const workspaceId = created.logs.workspaceId;
      const first = created.setting!;
      expect(first.settingId).toMatch(/diagnosticSettings/i);
      expect(first.workspace?.toLowerCase()).toEqual(workspaceId.toLowerCase());
      const observed = yield* getSetting(workspaceId, first.settingName);
      expect(observed.properties?.workspaceId?.toLowerCase()).toEqual(workspaceId.toLowerCase());
      expect(
        observed.properties?.logs?.filter((log) => log.enabled).map((log) => log.categoryGroup),
      ).toEqual(["allLogs"]);

      // Redeploying unchanged plans no update.
      const plan = yield* stack.plan(program({}));
      expect(plan.resources.LogsAudit?.action).toEqual("noop");

      // In-place update: the audit group only, plus metrics.
      const updated = yield* stack.deploy(
        program({ logs: [{ categoryGroup: "audit" }], metrics: [{ category: "AllMetrics" }] }),
      );
      expect(updated.setting!.settingId).toEqual(first.settingId);
      const reobserved = yield* getSetting(workspaceId, first.settingName);
      expect(
        reobserved.properties?.logs?.filter((log) => log.enabled).map((log) => log.categoryGroup),
      ).toEqual(["audit"]);
      expect(
        reobserved.properties?.metrics?.filter((m) => m.enabled).map((m) => m.category),
      ).toEqual(["AllMetrics"]);

      // Renaming replaces the setting.
      const renamed = yield* stack.deploy(program({ name: "alchemy-ds-renamed" }));
      expect(renamed.setting!.settingName).toEqual("alchemy-ds-renamed");
      expect((yield* getSetting(workspaceId, "alchemy-ds-renamed")).name).toEqual(
        "alchemy-ds-renamed",
      );
      expect(yield* settingGone(workspaceId, first.settingName)).toEqual("gone");

      // Removing it deletes it.
      yield* stack.deploy(program());
      expect(yield* settingGone(workspaceId, "alchemy-ds-renamed")).toEqual("gone");

      yield* stack.destroy();
    }),
  {
    tags: ["provider:azure", "provider:azure:monitor", "live"],
    timeout: 600_000,
  },
);

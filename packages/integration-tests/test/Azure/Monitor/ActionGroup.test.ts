import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as monitor from "@distilled.cloud/azure/monitor";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Azure.providers() });

const LOCATION = "eastus";

const getGroup = (resourceGroupName: string, actionGroupName: string) =>
  Effect.gen(function* () {
    const { subscriptionId } = yield* Azure.AzureEnvironment.current;
    return yield* monitor.GetActionGroup({ subscriptionId, resourceGroupName, actionGroupName });
  });

const groupGone = (resourceGroupName: string, actionGroupName: string) =>
  getGroup(resourceGroupName, actionGroupName).pipe(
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

interface GroupProps {
  name?: string;
  enabled?: boolean;
  emails: string[];
  webhook?: string;
  tags: Record<string, string>;
}

const program = (props?: GroupProps) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", { location: LOCATION });
    if (props === undefined) return { group };
    const actions = yield* Azure.Monitor.ActionGroup("OnCall", {
      resourceGroup: group.resourceGroupName,
      name: props.name,
      shortName: "oncall",
      enabled: props.enabled,
      emailReceivers: props.emails.map((emailAddress, i) => ({
        name: `email${i}`,
        emailAddress,
        useCommonAlertSchema: true,
      })),
      webhookReceivers:
        props.webhook === undefined ? undefined : [{ name: "hook", serviceUri: props.webhook }],
      tags: props.tags,
    });
    return { group, actions };
  });

// Free: action groups bill per notification, and none is sent. ~2 minutes.
test.provider(
  "create, update, replace, and delete an action group",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        program({ emails: ["oncall@example.com"], tags: { env: "test" } }),
      );
      const rg = created.group.resourceGroupName;
      const first = created.actions!;
      expect(first.actionGroupId).toMatch(/actionGroups/i);
      expect(first.shortName).toEqual("oncall");
      expect(first.enabled).toBe(true);
      const observed = yield* getGroup(rg, first.actionGroupName);
      expect(observed.location.toLowerCase()).toEqual("global");
      expect(observed.properties?.emailReceivers?.map((r) => r.emailAddress)).toEqual([
        "oncall@example.com",
      ]);
      expect(observed.tags?.env).toEqual("test");
      expect(observed.tags?.["alchemy::id"]).toEqual("OnCall");

      // Redeploying unchanged plans no update.
      const plan = yield* stack.plan(
        program({ emails: ["oncall@example.com"], tags: { env: "test" } }),
      );
      expect(plan.resources.OnCall?.action).toEqual("noop");

      // In-place update: receivers, enabled, tags.
      const updated = yield* stack.deploy(
        program({
          enabled: false,
          emails: ["oncall@example.com", "backup@example.com"],
          webhook: "https://example.com/alerts",
          tags: { env: "prod" },
        }),
      );
      expect(updated.actions!.actionGroupId).toEqual(first.actionGroupId);
      expect(updated.actions!.enabled).toBe(false);
      const reobserved = yield* getGroup(rg, first.actionGroupName);
      expect(reobserved.properties?.emailReceivers?.map((r) => r.emailAddress)).toEqual([
        "oncall@example.com",
        "backup@example.com",
      ]);
      expect(reobserved.properties?.webhookReceivers?.[0]?.serviceUri).toEqual(
        "https://example.com/alerts",
      );
      expect(reobserved.properties?.enabled).toBe(false);
      expect(reobserved.tags?.env).toEqual("prod");

      // Renaming replaces the group.
      const renamed = yield* stack.deploy(
        program({ name: "alchemy-ag-renamed", emails: ["oncall@example.com"], tags: {} }),
      );
      expect(renamed.actions!.actionGroupName).toEqual("alchemy-ag-renamed");
      expect((yield* getGroup(rg, "alchemy-ag-renamed")).properties?.enabled).toBe(true);
      expect(yield* groupGone(rg, first.actionGroupName)).toEqual("gone");

      // Removing it deletes it.
      yield* stack.deploy(program());
      expect(yield* groupGone(rg, "alchemy-ag-renamed")).toEqual("gone");

      yield* stack.destroy();
    }),
  {
    tags: ["provider:azure", "provider:azure:monitor", "live"],
    timeout: 600_000,
  },
);

import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as devcenter from "@distilled.cloud/azure/devcenter";
import * as Effect from "effect/Effect";
import { logLevel, subscription, tags, waitGone, devCenters } from "./util.ts";

const { test } = Test.make({ limit: devCenters, providers: Azure.providers() });

const getDevCenter = (resourceGroupName: string, devCenterName: string) =>
  Effect.gen(function* () {
    return yield* devcenter.GetDevCenter({
      subscriptionId: yield* subscription,
      resourceGroupName,
      devCenterName,
    });
  });

const program = (props: { location: string; displayName: string; tags: Record<string, string> }) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", {
      location: "eastus",
    });
    const center = yield* Azure.DevCenter.DevCenter("Center", {
      resourceGroup: group.resourceGroupName,
      location: props.location,
      identity: { type: "SystemAssigned" },
      displayName: props.displayName,
      tags: props.tags,
    });
    return { group, center };
  });

// Dev centers are free; ~1-3 minutes per create.
// Slow: each dev center delete takes about five minutes, and the test
// deletes two (the replaced one and the last); skipped with --fast.
test.provider.skipIf(!!process.env.FAST)(
  "create, update, replace, and delete a dev center",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { group, center } = yield* stack.deploy(
        program({ location: "eastus", displayName: "One", tags: { a: "1" } }),
      );
      expect(center.identityType).toEqual("SystemAssigned");
      const observed = yield* getDevCenter(group.resourceGroupName, center.devCenterName);
      expect(center.devCenterUri).toMatch(/^https:\/\/[^/]+\.devcenter\.azure\.com\/?$/);
      expect(center.devCenterUri).toEqual(observed.properties?.devCenterUri);
      expect(center.principalId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(center.principalId).toEqual(observed.identity?.principalId);
      expect(observed.properties?.displayName).toEqual("One");
      expect(observed.tags?.a).toEqual("1");
      expect(observed.tags?.["alchemy::id"]).toEqual("Center");

      // In place: display name and tags.
      const updated = yield* stack.deploy(
        program({ location: "eastus", displayName: "Two", tags: { a: "2" } }),
      );
      expect(updated.center.devCenterId).toEqual(center.devCenterId);
      const reobserved = yield* getDevCenter(group.resourceGroupName, center.devCenterName);
      expect(reobserved.properties?.displayName).toEqual("Two");
      expect(reobserved.tags?.a).toEqual("2");

      // Replacement: the location is immutable.
      const replaced = yield* stack.deploy(
        program({ location: "westus3", displayName: "Two", tags: { a: "2" } }),
      );
      expect(replaced.center.devCenterName).not.toEqual(center.devCenterName);
      expect(replaced.center.location).toEqual("westus3");
      expect(yield* waitGone(getDevCenter(group.resourceGroupName, center.devCenterName))).toEqual(
        "gone",
      );

      yield* stack.destroy();
      expect(
        yield* waitGone(getDevCenter(group.resourceGroupName, replaced.center.devCenterName)),
      ).toEqual("gone");
    }).pipe(logLevel),
  { tags, timeout: 1_800_000 },
);

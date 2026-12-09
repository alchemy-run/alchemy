import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as netapp from "@distilled.cloud/azure/netapp";
import * as Effect from "effect/Effect";
import { LOCATION, logLevel, subscription, tags, waitGone } from "./util.ts";

const { test } = Test.make({ providers: Azure.providers() });

const getAccount = (resourceGroupName: string, accountName: string) =>
  Effect.gen(function* () {
    return yield* netapp.GetAccount({
      subscriptionId: yield* subscription,
      resourceGroupName,
      accountName,
    });
  });

const program = (props: { location: string; tags: Record<string, string> }) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", {
      location: LOCATION,
    });
    const account = yield* Azure.NetApp.Account("Files", {
      resourceGroup: group.resourceGroupName,
      location: props.location,
      tags: props.tags,
    });
    return { group, account };
  });

// Free: the account bills nothing; under a minute.
test.provider(
  "create, update, replace, and delete a netapp account",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { group, account } = yield* stack.deploy(
        program({ location: LOCATION, tags: { env: "test" } }),
      );
      expect(account.location).toEqual(LOCATION);
      expect(account.tags).toEqual({ env: "test" });
      const observed = yield* getAccount(group.resourceGroupName, account.accountName);
      expect(observed.properties?.provisioningState).toEqual("Succeeded");
      expect(observed.tags?.env).toEqual("test");
      expect(observed.tags?.["alchemy::id"]).toEqual("Files");

      // In place: tags.
      const updated = yield* stack.deploy(program({ location: LOCATION, tags: { env: "prod" } }));
      expect(updated.account.accountId).toEqual(account.accountId);
      const reobserved = yield* getAccount(group.resourceGroupName, account.accountName);
      expect(reobserved.tags?.env).toEqual("prod");

      // Replacement: location.
      const replaced = yield* stack.deploy(program({ location: "westus2", tags: { env: "prod" } }));
      expect(replaced.account.accountName).not.toEqual(account.accountName);
      const moved = yield* getAccount(group.resourceGroupName, replaced.account.accountName);
      expect(moved.location).toEqual("westus2");
      expect(yield* waitGone(getAccount(group.resourceGroupName, account.accountName))).toEqual(
        "gone",
      );

      yield* stack.destroy();
      expect(
        yield* waitGone(getAccount(group.resourceGroupName, replaced.account.accountName)),
      ).toEqual("gone");
    }).pipe(logLevel),
  { tags, timeout: 900_000 },
);

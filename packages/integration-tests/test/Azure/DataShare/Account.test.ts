import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as datashare from "@distilled.cloud/azure/datashare";
import * as Effect from "effect/Effect";
import { logLevel, subscription, tags, waitGone } from "./util.ts";

const { test } = Test.make({ providers: Azure.providers() });

const program = (props: { tags?: Record<string, string> }) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", {
      location: "eastus",
    });
    const account = yield* Azure.DataShare.Account("Account", {
      resourceGroup: group.resourceGroupName,
      tags: props.tags,
    });
    return { group, account };
  });

// Skipped: Azure retired Data Share for new accounts ("Creation of new Azure
// Data Share accounts is no longer supported. You can continue to manage
// existing accounts."), so no account can be created to test against; see
// the probe in Account.test.ts.
// Data Share accounts are free; ~1-2 minutes to create.
test.provider.skip(
  "create, update tags, and delete a data share account",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { group, account } = yield* stack.deploy(program({ tags: { env: "test" } }));
      const get = () =>
        Effect.gen(function* () {
          return yield* datashare.GetAccount({
            subscriptionId: yield* subscription,
            resourceGroupName: group.resourceGroupName,
            accountName: account.accountName,
          });
        });
      expect(account.principalId).not.toEqual("");
      expect(account.provisioningState).toEqual("Succeeded");
      const observed = yield* get();
      expect(observed.identity.type).toEqual("SystemAssigned");
      expect(observed.tags?.env).toEqual("test");
      expect(observed.tags?.["alchemy::id"]).toEqual("Account");

      // In-place: tags.
      const updated = yield* stack.deploy(program({ tags: { env: "prod", team: "data" } }));
      expect(updated.account.accountId).toEqual(account.accountId);
      expect(updated.account.tags).toEqual({ env: "prod", team: "data" });
      const reobserved = yield* get();
      expect(reobserved.tags?.env).toEqual("prod");
      expect(reobserved.tags?.team).toEqual("data");

      yield* stack.destroy();
      expect(yield* waitGone(get())).toEqual("gone");
    }).pipe(logLevel),
  { tags, timeout: 600_000 },
);

// Free, nothing is created: new Data Share accounts are refused with a typed
// error.
test.provider(
  "Azure refuses new Data Share accounts with a typed error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const failed = yield* stack.deploy(program({})).pipe(Effect.flip);
      expect(failed._tag).toEqual("DataShareAccountCreationRetired");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 600_000 },
);

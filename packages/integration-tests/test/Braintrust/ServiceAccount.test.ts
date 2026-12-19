import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as groupsApi from "@distilled.cloud/braintrust/groups";
import * as organizationsApi from "@distilled.cloud/braintrust/organizations";
import * as serviceTokensApi from "@distilled.cloud/braintrust/service_tokens";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { testName } from "../names.ts";
import { loseCreateReply } from "./lookup.ts";

const { test } = Test.make({ providers: Braintrust.providers() });

const tags = ["provider:braintrust", "provider:braintrust:service-account", "live"];

/**
 * Braintrust can't read a service account back, but a group lists it while
 * it exists and drops it once it is removed. This test-owned group, made
 * through the API, is how the test sees the account out of band.
 */
const withProbeGroup = <A, E, R>(use: (groupId: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    groupsApi.createGroup({ name: testName("alchemy-test-bt-sa-probe") }),
    (group) => use(group.id),
    (group) =>
      groupsApi.deleteGroup({ group_id: group.id }).pipe(
        Effect.catchTag("ResourceInaccessible", () => Effect.void),
        Effect.ignore,
      ),
  );

const watch = (groupId: string, serviceAccountId: string) =>
  groupsApi
    .updateGroup({ group_id: groupId, add_member_users: [serviceAccountId] })
    .pipe(Effect.map((group) => group.member_users ?? []));

/** Ids of the accounts named `name` that carry Alchemy's marker token. */
const markedAccounts = (name: string) =>
  Stream.runCollect(serviceTokensApi.getServiceToken.items({})).pipe(
    Effect.map((tokens) =>
      tokens
        .filter((t) => t.name === "created-by-alchemy" && t.service_account_name === name)
        .map((t) => t.service_account_id),
    ),
  );

const expectRemoved = (groupId: string, serviceAccountId: string) =>
  Effect.gen(function* () {
    const listed = yield* groupsApi.getGroupByGroupId({ group_id: groupId }).pipe(
      Effect.map((group) => (group.member_users ?? []).includes(serviceAccountId)),
      Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (found) => !found, times: 10 }),
    );
    expect(listed).toBe(false);
  });

test.provider(
  "create a service account and remove it",
  (stack) =>
    withProbeGroup((probe) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const account = yield* stack.deploy(Braintrust.ServiceAccount("Account", {}));
        expect(account.serviceAccountId).toMatch(/^[0-9a-f-]{36}$/);
        expect(account.email).toContain(account.name);
        expect(yield* watch(probe, account.serviceAccountId)).toContain(account.serviceAccountId);
        expect(yield* markedAccounts(account.name)).toEqual([account.serviceAccountId]);

        const plan = yield* stack.plan(Braintrust.ServiceAccount("Account", {}));
        expect(plan.resources.Account.action).toBe("noop");

        yield* stack.destroy();
        yield* expectRemoved(probe, account.serviceAccountId);
      }),
    ),
  { tags },
);

test.provider(
  "renaming a service account replaces it and removes the old one",
  (stack) =>
    withProbeGroup((probe) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const first = yield* stack.deploy(
          Braintrust.ServiceAccount("Account", { name: testName("alchemy-test-bt-sa-a") }),
        );
        expect(first.name).toBe(testName("alchemy-test-bt-sa-a"));
        expect(yield* watch(probe, first.serviceAccountId)).toContain(first.serviceAccountId);

        const renamed = yield* stack.deploy(
          Braintrust.ServiceAccount("Account", { name: testName("alchemy-test-bt-sa-b") }),
        );
        expect(renamed.serviceAccountId).not.toBe(first.serviceAccountId);
        expect(renamed.name).toBe(testName("alchemy-test-bt-sa-b"));
        expect(yield* watch(probe, renamed.serviceAccountId)).toContain(renamed.serviceAccountId);
        yield* expectRemoved(probe, first.serviceAccountId);

        yield* stack.destroy();
        yield* expectRemoved(probe, renamed.serviceAccountId);
      }),
    ),
  { tags },
);

test.provider(
  "a create whose reply was lost keeps one account under its name",
  (stack) =>
    withProbeGroup((probe) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const lost = yield* stack.deploy(Braintrust.ServiceAccount("Account", {}));
        // A retried create leaves a second account under the same name.
        const retried = yield* organizationsApi.updateOrganizationMembers({
          invite_users: {
            service_accounts: [
              { name: lost.name, token_name: "created-by-alchemy", token_expires_in_seconds: 1 },
            ],
          },
        });
        const retriedId = retried.added_users?.[0]?.id ?? "";
        expect(retriedId).not.toBe("");
        yield* watch(probe, lost.serviceAccountId);
        yield* watch(probe, retriedId);
        yield* loseCreateReply(stack, "Account");

        const account = yield* stack.deploy(Braintrust.ServiceAccount("Account", {}));
        expect([lost.serviceAccountId, retriedId]).toContain(account.serviceAccountId);
        const other = account.serviceAccountId === retriedId ? lost.serviceAccountId : retriedId;
        yield* expectRemoved(probe, other);
        expect(yield* markedAccounts(account.name)).toEqual([account.serviceAccountId]);

        yield* stack.destroy();
        yield* expectRemoved(probe, account.serviceAccountId);
      }),
    ),
  { tags },
);

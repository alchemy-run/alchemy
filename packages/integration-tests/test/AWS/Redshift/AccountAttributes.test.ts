import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as redshift from "@distilled.cloud/aws/redshift";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const readIdentity = redshift.describeAccountAttributes({}).pipe(
  Effect.map((r) => ({
    mode: r.IdentityConfiguration?.IdentityFederation?.Mode ?? "DEFAULT",
    roles: [...(r.IdentityConfiguration?.SystemRolesFederation?.Roles ?? [])].sort(),
  })),
);

// The identity configuration is one setting per account and Region, shared
// by every test in the account, so the case captures what it finds and
// asserts that destroy restores it.
describe(
  "AWS.Redshift.AccountAttributes",
  { tags: ["provider:aws", "provider:aws:redshift", "live"] },
  () => {
    test.provider(
      "sets the identity configuration, updates one setting, and restores on destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const before = yield* readIdentity;

          const account = (identityConfiguration: AWS.Redshift.AccountIdentityConfiguration) =>
            Effect.gen(function* () {
              const account = yield* AWS.Redshift.AccountAttributes("Account", {
                identityConfiguration,
              });
              return {
                identityConfiguration: account.identityConfiguration,
                managed: account.managed,
                prior: account.priorIdentityConfiguration,
              };
            });

          // Manage the mode only: the roles keep the value the account had.
          const federated = yield* stack.deploy(
            account({ identityFederation: { mode: "FEDERATED" } }),
          );
          expect(federated.identityConfiguration).toEqual({
            identityFederation: { mode: "FEDERATED" },
            systemRolesFederation: { roles: before.roles },
          });
          expect(federated.managed).toEqual(["identityFederation"]);
          expect(federated.prior).toEqual({
            identityFederation: { mode: before.mode },
            systemRolesFederation: { roles: before.roles },
          });
          expect(yield* readIdentity).toEqual({ mode: "FEDERATED", roles: before.roles });

          const unchanged = yield* stack.plan(
            account({ identityFederation: { mode: "FEDERATED" } }),
          );
          expect(unchanged.resources.Account?.action).toBe("noop");

          // Change the mode and start managing the roles, in place.
          const withGroups = yield* stack.deploy(
            account({
              identityFederation: { mode: "FEDERATED_WITH_GROUPS" },
              systemRolesFederation: { roles: ["sys:monitor"] },
            }),
          );
          expect(withGroups.managed).toEqual(["identityFederation", "systemRolesFederation"]);
          expect(withGroups.prior.identityFederation.mode).toBe(before.mode);
          expect(yield* readIdentity).toEqual({
            mode: "FEDERATED_WITH_GROUPS",
            roles: ["sys:monitor"],
          });

          // Dropping the roles from the props hands them back: they return
          // to the prior value while the mode stays managed.
          const released = yield* stack.deploy(
            account({ identityFederation: { mode: "FEDERATED_WITH_GROUPS" } }),
          );
          expect(released.managed).toEqual(["identityFederation"]);
          expect(yield* readIdentity).toEqual({
            mode: "FEDERATED_WITH_GROUPS",
            roles: before.roles,
          });

          yield* stack.destroy();
          expect(yield* readIdentity).toEqual(before);
        }),
      { timeout: 180_000, exclusive: "aws:redshift-account-attributes" },
    );
  },
);

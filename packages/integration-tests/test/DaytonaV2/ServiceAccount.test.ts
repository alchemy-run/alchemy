import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as projects from "@distilled.cloud/daytona/v2/projects";
import * as serviceAccounts from "@distilled.cloud/daytona/v2/service_accounts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: DaytonaV2.providers() });
const cp = DaytonaV2.withControlPlaneAuth("DaytonaV2.ServiceAccount.test");

const findAccount = (orgId: string, id: string) =>
  cp(
    serviceAccounts.getServiceAccount({ org_id: orgId, service_account_id: id }).pipe(
      // Deleting archives the account: the record stays, with `archived_at` set.
      Effect.map((sa) => (sa.archived_at ? undefined : sa)),
      Effect.catchTag("NotFound", () => Effect.undefined),
    ),
  );

const projectAccounts = (projectId: string) =>
  cp(
    projects.listProjectServiceAccounts.items({ project_id: projectId }).pipe(Stream.runCollect),
  ).pipe(
    Effect.map((all) => Array.from(all).map((a) => a.id)),
    // A deleted project has no attachments left.
    Effect.catchTag("NotFound", () => Effect.succeed([] as string[])),
  );

const app = (roles: string[], description: string) =>
  Effect.gen(function* () {
    const account = yield* DaytonaV2.ServiceAccount("CiBot", { roles, description });
    // The default project is open to every service account, so attach to a
    // project of its own.
    const project = yield* DaytonaV2.Project("CiProject", {});
    const attached = yield* DaytonaV2.ProjectServiceAccount("CiBotHere", {
      project,
      serviceAccount: account,
    });
    return { account, attached };
  });

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
test.provider(
  "create a service account with built-in roles, attach it to a project, update roles in place, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(app(["read-only"], "CI reader"));
      const { account, attached } = created;
      expect(account.roles).toEqual(["read-only"]);
      expect((yield* findAccount(account.orgId, account.serviceAccountId))?.description).toBe(
        "CI reader",
      );
      expect(yield* projectAccounts(attached.projectId)).toContain(account.serviceAccountId);

      const updated = yield* stack.deploy(app(["developer"], "CI deployer"));
      expect(updated.account.serviceAccountId).toBe(account.serviceAccountId);
      expect(updated.account.roles).toEqual(["developer"]);
      const observed = yield* findAccount(account.orgId, account.serviceAccountId);
      expect(observed?.roles).toEqual(["developer"]);
      expect(observed?.description).toBe("CI deployer");

      yield* stack.destroy();
      expect(yield* findAccount(account.orgId, account.serviceAccountId)).toBeUndefined();
      expect(yield* projectAccounts(attached.projectId)).not.toContain(account.serviceAccountId);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

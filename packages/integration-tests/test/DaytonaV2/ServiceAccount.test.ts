import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as projects from "@distilled.cloud/daytona/v2/projects";
import * as serviceAccounts from "@distilled.cloud/daytona/v2/service_accounts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: DaytonaV2.providers() });
const cp = DaytonaV2.withControlPlaneAuth("DaytonaV2.ServiceAccount.test");

/** The organization, or `undefined` once it is deleted (read out of band). */
const findOrg = (orgId: string) =>
  cp(
    organizations
      .getOrg({ org_id: orgId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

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
    // A personal organization can't have service accounts, so the stack brings
    // an organization of its own.
    const org = yield* DaytonaV2.Organization("CiOrg", {});
    const account = yield* DaytonaV2.ServiceAccount("CiBot", {
      organization: org,
      roles,
      description,
    });
    // The default project is open to every service account, so attach to a
    // project of its own.
    const project = yield* DaytonaV2.Project("CiProject", { organization: org });
    const attached = yield* DaytonaV2.ProjectServiceAccount("CiBotHere", {
      project,
      serviceAccount: account,
    });
    return { account, attached };
  });

// Control-plane resources need a user session: sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
//
// Gated: a personal organization refuses service accounts, so the test brings
// its own organization, and Daytona's v0 sync sometimes re-creates that
// organization after it is deleted (`from_v0: true`), where it can only be
// removed by Daytona support. Set DAYTONA_TEST_SERVICE_ACCOUNTS=1 to run it.
test.provider.skipIf(!process.env.DAYTONA_TEST_SERVICE_ACCOUNTS)(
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

      // Detach from the project, keeping the account and the project.
      yield* stack.deploy(
        Effect.gen(function* () {
          const org = yield* DaytonaV2.Organization("CiOrg", {});
          yield* DaytonaV2.ServiceAccount("CiBot", {
            organization: org,
            roles: ["developer"],
            description: "CI deployer",
          });
          yield* DaytonaV2.Project("CiProject", { organization: org });
        }),
      );
      expect(yield* projectAccounts(attached.projectId)).not.toContain(account.serviceAccountId);
      expect(yield* findAccount(account.orgId, account.serviceAccountId)).toBeDefined();

      // Remove the account, keeping the organization so the check below sees it.
      yield* stack.deploy(DaytonaV2.Organization("CiOrg", {}));
      expect(yield* findAccount(account.orgId, account.serviceAccountId)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* findOrg(account.orgId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

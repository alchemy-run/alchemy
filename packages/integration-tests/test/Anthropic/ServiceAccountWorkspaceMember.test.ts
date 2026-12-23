import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { StandingWorkspace } from "./fixtures/standing.ts";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

// Service accounts and federation take an OAuth access token with the
// `org:admin` scope, from a browser sign-in (`ant auth login --admin`), and
// refuse every API key. The lifecycle runs when a token is in the profile
// or in ANTHROPIC_AUTH_TOKEN; the probe below runs everywhere.
const oauth = !!process.env.ANTHROPIC_TEST_OAUTH;

test.provider(
  "service accounts are refused to an Admin API key with the typed OAuthTokenRequired",
  () =>
    Effect.gen(function* () {
      const refused = yield* organizations.listServiceAccounts({}).pipe(
        Effect.as("listed"),
        Effect.catchTag("OAuthTokenRequired", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(refused).toBe("OAuthTokenRequired");
    }),
  { tags, timeout: 60_000 },
);

test.provider.skipIf(!oauth)(
  "add the standing service account to a workspace, change its role, and remove it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (role: "workspace_developer" | "workspace_user") =>
        Effect.gen(function* () {
          const workspace = yield* StandingWorkspace;
          const account = yield* Anthropic.ServiceAccount("Deployer", {
            name: "alchemy-test-deployer",
            description: "alchemy test",
          }).pipe(adopt(true), RemovalPolicy.retain());
          const member = yield* Anthropic.ServiceAccountWorkspaceMember("DeployerInStanding", {
            workspace: workspace.workspaceId,
            serviceAccount: account.serviceAccountId,
            role,
          });
          return { workspace, account, member };
        });
      const observe = (workspace_id: string, service_account_id: string) =>
        organizations.getServiceAccountWorkspaceMember({ workspace_id, service_account_id }).pipe(
          Effect.map((member) => member.workspace_role),
          Effect.catchTag("NotFound", () => Effect.succeed("gone")),
          Anthropic.asOAuth,
        );

      const created = yield* stack.deploy(program("workspace_developer"));
      const { workspaceId } = created.workspace;
      const { serviceAccountId } = created.account;
      expect(created.member.role).toBe("workspace_developer");
      expect(yield* observe(workspaceId, serviceAccountId)).toBe("workspace_developer");

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(program("workspace_developer"));
      expect(plan.resources.DeployerInStanding?.action).toBe("noop");

      // A new role updates the membership in place.
      const updated = yield* stack.deploy(program("workspace_user"));
      expect(updated.member.role).toBe("workspace_user");
      expect(yield* observe(workspaceId, serviceAccountId)).toBe("workspace_user");

      // Destroy removes the membership; the account stays.
      yield* stack.destroy();
      expect(yield* observe(workspaceId, serviceAccountId)).toBe("gone");
    }),
  {
    tags,
    timeout: 180_000,
    exclusive: ["anthropic:standing-workspace", "anthropic:standing-service-account"],
  },
);

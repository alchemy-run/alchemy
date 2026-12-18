import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";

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

// A service account can be archived but never deleted, so the suite owns
// one standing account that every run adopts and retains.
test.provider.skipIf(!oauth)(
  "adopt the standing service account, change its description, and keep it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (description: string) =>
        Effect.gen(function* () {
          const account = yield* Anthropic.ServiceAccount("Deployer", {
            name: "alchemy-test-deployer",
            description: description,
          }).pipe(adopt(true), RemovalPolicy.retain());
          return account;
        });

      const created = yield* stack.deploy(program("alchemy test"));
      expect(created.serviceAccountId).toMatch(/^svac_/);
      expect(created.organizationRole).toBe("developer");

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(program("alchemy test"));
      expect(plan.resources.Deployer?.action).toBe("noop");

      // A new description updates in place.
      const updated = yield* stack.deploy(program("alchemy test, updated"));
      expect(updated.serviceAccountId).toBe(created.serviceAccountId);
      const account = yield* organizations
        .getServiceAccount({ service_account_id: created.serviceAccountId })
        .pipe(Anthropic.asOAuth);
      expect(account.description).toBe("alchemy test, updated");

      // Destroy retains the standing account, still active.
      yield* stack.destroy();
      const kept = yield* organizations
        .getServiceAccount({ service_account_id: created.serviceAccountId })
        .pipe(Anthropic.asOAuth);
      expect(kept.archived_at).toBeNull();
    }),
  { tags, timeout: 120_000, exclusive: "anthropic:standing-service-account" },
);

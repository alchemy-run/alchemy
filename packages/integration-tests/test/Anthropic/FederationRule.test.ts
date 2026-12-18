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
  "federation rules are refused to an Admin API key with the typed OAuthTokenRequired",
  () =>
    Effect.gen(function* () {
      const refused = yield* organizations.listFederationRules({}).pipe(
        Effect.as("listed"),
        Effect.catchTag("OAuthTokenRequired", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(refused).toBe("OAuthTokenRequired");
    }),
  { tags, timeout: 60_000 },
);

// A rule can be archived but never deleted, so the suite owns one standing
// rule, with its account and issuer, that every run adopts and retains.
test.provider.skipIf(!oauth)(
  "adopt the standing rule, change its match and token lifetime, and keep it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: { ref: string; lifetime: number }) =>
        Effect.gen(function* () {
          const workspace = yield* StandingWorkspace;
          const account = yield* Anthropic.ServiceAccount("Deployer", {
            name: "alchemy-test-deployer",
            description: "alchemy test",
          }).pipe(adopt(true), RemovalPolicy.retain());
          const issuer = yield* Anthropic.FederationIssuer("GitHub", {
            name: "alchemy-test-github",
            issuerUrl: "https://token.actions.githubusercontent.com",
          }).pipe(adopt(true), RemovalPolicy.retain());
          const rule = yield* Anthropic.FederationRule("DeployFromMain", {
            name: "alchemy-test-deploy-from-main",
            issuer: issuer.federationIssuerId,
            serviceAccount: account.serviceAccountId,
            match: {
              audience: "https://api.anthropic.com",
              claims: { repository: "alchemy-run/alchemy-test", ref: options.ref },
            },
            oauthScope: "workspace:developer",
            workspaces: [workspace.workspaceId],
            tokenLifetimeSeconds: options.lifetime,
          }).pipe(adopt(true), RemovalPolicy.retain());
          return { workspace, account, issuer, rule };
        });
      const observe = (federation_rule_id: string) =>
        organizations.getFederationRule({ federation_rule_id }).pipe(Anthropic.asOAuth);

      const first = { ref: "refs/heads/main", lifetime: 600 };
      const created = yield* stack.deploy(program(first));
      expect(created.rule.issuerId).toBe(created.issuer.federationIssuerId);
      expect(created.rule.serviceAccountId).toBe(created.account.serviceAccountId);
      expect(created.rule.workspaceIds).toEqual([created.workspace.workspaceId]);
      const rule = yield* observe(created.rule.federationRuleId);
      expect(rule.match.claims?.ref).toBe("refs/heads/main");
      expect(rule.token_lifetime_seconds).toBe(600);

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(program(first));
      expect(plan.resources.DeployFromMain?.action).toBe("noop");

      // A new match and lifetime update in place.
      const updated = yield* stack.deploy(program({ ref: "refs/heads/release", lifetime: 900 }));
      expect(updated.rule.federationRuleId).toBe(created.rule.federationRuleId);
      const changed = yield* observe(created.rule.federationRuleId);
      expect(changed.match.claims?.ref).toBe("refs/heads/release");
      expect(changed.token_lifetime_seconds).toBe(900);

      // Destroy retains the standing rule, still active.
      yield* stack.destroy();
      expect((yield* observe(created.rule.federationRuleId)).archived_at).toBeNull();
    }),
  {
    tags,
    timeout: 180_000,
    exclusive: [
      "anthropic:standing-workspace",
      "anthropic:standing-service-account",
      "anthropic:standing-issuer",
    ],
  },
);

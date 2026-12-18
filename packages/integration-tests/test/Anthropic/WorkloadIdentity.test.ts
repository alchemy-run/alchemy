import * as Anthropic from "@alchemy.run/anthropic";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as betaOrganizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as tunnels from "@distilled.cloud/anthropic/unstable/beta_tunnels";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { StandingWorkspace } from "./fixtures/standing.ts";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

// Service accounts and federation take an OAuth access token with the
// `org:admin` scope, from a browser sign-in (`ant auth login --admin`), and
// refuse every API key. The lifecycle runs when a token is in the profile
// or in ANTHROPIC_AUTH_TOKEN; the probes below run everywhere.
const oauth = !!process.env.ANTHROPIC_TEST_OAUTH;

describe("with an Admin API key", () => {
  test.provider(
    "service accounts are refused with the typed OAuthTokenRequired",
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

  test.provider(
    "federation issuers and rules are refused with the typed OAuthTokenRequired",
    () =>
      Effect.gen(function* () {
        const issuers = yield* organizations.listFederationIssuers({}).pipe(
          Effect.as("listed"),
          Effect.catchTag("OAuthTokenRequired", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
        const rules = yield* organizations.listFederationRules({}).pipe(
          Effect.as("listed"),
          Effect.catchTag("OAuthTokenRequired", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
        expect(issuers).toBe("OAuthTokenRequired");
        expect(rules).toBe("OAuthTokenRequired");
      }),
    { tags, timeout: 60_000 },
  );

  test.provider(
    "writing a telemetry destination is refused with the typed OAuthTokenRequired",
    () =>
      Effect.gen(function* () {
        const anthropicBeta = ["telemetry-destinations-2026-08-11"];
        // An Admin API key may read destinations, and nothing more.
        const listed = yield* betaOrganizations
          .listTelemetryDestinations({ anthropicBeta })
          .pipe(Effect.as("listed"), Anthropic.asAdmin);
        expect(listed).toBe("listed");
        const refused = yield* betaOrganizations
          .createTelemetryDestination({
            endpoint_url: "https://otel.example.com",
            workspaces: { type: "all" },
            anthropicBeta,
          })
          .pipe(
            Effect.as("created"),
            Effect.catchTag("OAuthTokenRequired", (error) => Effect.succeed(error._tag)),
            Anthropic.asAdmin,
          );
        expect(refused).toBe("OAuthTokenRequired");
      }),
    { tags, timeout: 60_000 },
  );

  test.provider(
    "RBAC groups are refused with the typed MissingScopes",
    () =>
      Effect.gen(function* () {
        const refused = yield* organizations.listRbacGroups({}).pipe(
          Effect.as("listed"),
          Effect.catchTag("MissingScopes", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
        expect(refused).toBe("MissingScopes");
      }),
    { tags, timeout: 60_000 },
  );
});

describe("MCP tunnels", () => {
  const anthropicBeta = ["mcp-tunnels-2026-06-22"];

  // Neither kind of API key reaches the tunnel operations: a workspace key
  // is not accepted at all, and an admin key is recognised and denied.
  test.provider(
    "refuse a workspace API key with Unauthorized and an Admin API key with Forbidden",
    () =>
      Effect.gen(function* () {
        const workspaceKey = yield* tunnels.listTunnels({ anthropicBeta }).pipe(
          Effect.as("listed"),
          Effect.catchTag("Unauthorized", (error) => Effect.succeed(error._tag)),
        );
        expect(workspaceKey).toBe("Unauthorized");
        const adminKey = yield* tunnels.listTunnels({ anthropicBeta }).pipe(
          Effect.as("listed"),
          Effect.catchTag("Forbidden", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
        expect(adminKey).toBe("Forbidden");
        // Without the beta header the API says what it wants instead.
        const noBeta = yield* tunnels.listTunnels({}).pipe(
          Effect.as("listed"),
          Effect.catchTag("OAuthTokenRequired", (error) => Effect.succeed(error._tag)),
        );
        expect(noBeta).toBe("OAuthTokenRequired");
      }),
    { tags, timeout: 60_000 },
  );
});

// Service accounts, issuers and rules can be archived but never deleted, so
// the suite owns one standing set that every run adopts and retains.
test.provider.skipIf(!oauth)(
  "a service account, its workspace membership, an issuer and a rule",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: { description: string; ref: string; lifetime: number }) =>
        Effect.gen(function* () {
          const workspace = yield* StandingWorkspace;
          const account = yield* Anthropic.ServiceAccount("Deployer", {
            name: "alchemy-test-deployer",
            description: options.description,
          }).pipe(adopt(true), RemovalPolicy.retain());
          const member = yield* Anthropic.ServiceAccountWorkspaceMember("DeployerInStanding", {
            workspace: workspace.workspaceId,
            serviceAccount: account.serviceAccountId,
            role: "workspace_developer",
          });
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
          return { workspace, account, member, issuer, rule };
        });

      const first = { description: "alchemy test", ref: "refs/heads/main", lifetime: 600 };
      const created = yield* stack.deploy(program(first));
      expect(created.account.serviceAccountId).toMatch(/^svac_/);
      expect(created.account.organizationRole).toBe("developer");
      expect(created.member.role).toBe("workspace_developer");
      expect(created.issuer.issuerUrl).toBe("https://token.actions.githubusercontent.com");
      expect(created.rule.issuerId).toBe(created.issuer.federationIssuerId);
      expect(created.rule.serviceAccountId).toBe(created.account.serviceAccountId);
      expect(created.rule.workspaceIds).toEqual([created.workspace.workspaceId]);
      const rule = yield* organizations
        .getFederationRule({ federation_rule_id: created.rule.federationRuleId })
        .pipe(Anthropic.asOAuth);
      expect(rule.match.claims?.ref).toBe("refs/heads/main");
      expect(rule.token_lifetime_seconds).toBe(600);

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(program(first));
      expect(plan.resources.Deployer?.action).toBe("noop");
      expect(plan.resources.DeployFromMain?.action).toBe("noop");

      // A new description, match and lifetime update in place.
      const updated = yield* stack.deploy(
        program({ description: "alchemy test, updated", ref: "refs/heads/release", lifetime: 900 }),
      );
      expect(updated.account.serviceAccountId).toBe(created.account.serviceAccountId);
      expect(updated.rule.federationRuleId).toBe(created.rule.federationRuleId);
      const changed = yield* organizations
        .getFederationRule({ federation_rule_id: created.rule.federationRuleId })
        .pipe(Anthropic.asOAuth);
      expect(changed.match.claims?.ref).toBe("refs/heads/release");
      expect(changed.token_lifetime_seconds).toBe(900);
      const account = yield* organizations
        .getServiceAccount({ service_account_id: created.account.serviceAccountId })
        .pipe(Anthropic.asOAuth);
      expect(account.description).toBe("alchemy test, updated");

      // Destroy removes the membership; the standing account, issuer and
      // rule are retained, still active.
      yield* stack.destroy();
      const member = yield* organizations
        .getServiceAccountWorkspaceMember({
          workspace_id: created.workspace.workspaceId,
          service_account_id: created.account.serviceAccountId,
        })
        .pipe(
          Effect.as("member"),
          Effect.catchTag("NotFound", () => Effect.succeed("gone")),
          Anthropic.asOAuth,
        );
      expect(member).toBe("gone");
      const kept = yield* organizations
        .getServiceAccount({ service_account_id: created.account.serviceAccountId })
        .pipe(Anthropic.asOAuth);
      expect(kept.archived_at).toBeNull();
    }),
  { tags, timeout: 180_000, exclusive: "anthropic:standing-workspace" },
);

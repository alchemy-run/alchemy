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
  "federation issuers are refused to an Admin API key with the typed OAuthTokenRequired",
  () =>
    Effect.gen(function* () {
      const refused = yield* organizations.listFederationIssuers({}).pipe(
        Effect.as("listed"),
        Effect.catchTag("OAuthTokenRequired", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(refused).toBe("OAuthTokenRequired");
    }),
  { tags, timeout: 60_000 },
);

// An issuer can be archived but never deleted, so the suite owns one
// standing issuer that every run adopts and retains.
test.provider.skipIf(!oauth)(
  "adopt the standing issuer, plan nothing for unchanged props, and keep it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const issuer = yield* Anthropic.FederationIssuer("GitHub", {
          name: "alchemy-test-github",
          issuerUrl: "https://token.actions.githubusercontent.com",
        }).pipe(adopt(true), RemovalPolicy.retain());
        return issuer;
      });

      const created = yield* stack.deploy(program);
      expect(created.issuerUrl).toBe("https://token.actions.githubusercontent.com");
      const observed = yield* organizations
        .getFederationIssuer({ federation_issuer_id: created.federationIssuerId })
        .pipe(Anthropic.asOAuth);
      expect(observed.name).toBe("alchemy-test-github");

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(program);
      expect(plan.resources.GitHub?.action).toBe("noop");

      // Destroy retains the standing issuer, still active.
      yield* stack.destroy();
      const kept = yield* organizations
        .getFederationIssuer({ federation_issuer_id: created.federationIssuerId })
        .pipe(Anthropic.asOAuth);
      expect(kept.archived_at).toBeNull();
    }),
  { tags, timeout: 120_000, exclusive: "anthropic:standing-issuer" },
);

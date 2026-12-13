import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as iam from "@distilled.cloud/aws/iam";
import * as sts from "@distilled.cloud/aws/sts";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const program = Effect.gen(function* () {
  const federation = yield* AWS.IAM.OutboundWebIdentityFederation("OutboundFederation", {}).pipe(
    RemovalPolicy.retain(),
  );
  return { issuer: federation.issuer };
});

// Turning outbound federation off is account-wide and gives the account new
// signing keys, which breaks every relying party trusting the old ones for
// hours, so the test declares it retained the way bindings do: deploy turns
// it on (or adopts it), and destroy leaves it on.
test.provider(
  "turns outbound identity federation on and keeps it on after destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const out = yield* stack.deploy(program);
      expect(out.issuer).toMatch(/^https:\/\/[0-9a-f-]+\.tokens\.sts\.global\.api\.aws$/);
      const info = yield* iam.getOutboundWebIdentityFederationInfo({});
      expect(info.JwtVendingEnabled).toBe(true);
      expect(info.IssuerIdentifier).toEqual(out.issuer);

      // Redeploying unchanged plans no update.
      const plan = yield* stack.plan(program);
      expect(plan.resources.OutboundFederation?.action).toEqual("noop");

      // The deployer can now get a token from the account's issuer.
      const token = yield* sts.getWebIdentityToken({
        Audience: ["api://AzureADTokenExchange"],
        SigningAlgorithm: "RS256",
        DurationSeconds: 60,
      });
      expect(token.WebIdentityToken).toBeDefined();

      yield* stack.destroy();
      const after = yield* iam.getOutboundWebIdentityFederationInfo({});
      expect(after.IssuerIdentifier).toEqual(out.issuer);
    }),
  { tags: ["provider:aws", "provider:aws:iam", "live"], timeout: 120_000 },
);

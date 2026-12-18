import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as betaOrganizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

// RBAC groups, telemetry destinations, organization webhooks and MCP
// tunnels take an OAuth access token with the `org:admin` scope, from a
// browser sign-in (`ant auth login --admin`). These lifecycles run when one
// is in the profile or in ANTHROPIC_AUTH_TOKEN. What each answers to an API
// key is pinned in WorkloadIdentity.test.ts, which runs everywhere.
const oauth = !!process.env.ANTHROPIC_TEST_OAUTH;

const webhooksBeta = ["webhooks-2026-10-07"];

test.provider(
  "organization webhooks are refused to an Admin API key with NotFound",
  () =>
    Effect.gen(function* () {
      const refused = yield* betaOrganizations
        .listOrganizationWebhookEndpoints({ anthropicBeta: webhooksBeta })
        .pipe(
          Effect.as("listed"),
          Effect.catchTag("NotFound", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
      expect(refused).toBe("NotFound");
    }),
  { tags, timeout: 60_000 },
);

test.provider.skipIf(!oauth)(
  "create a webhook endpoint, change its events, rotate its secret, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: Partial<Anthropic.WebhookEndpointProps>) =>
        Effect.gen(function* () {
          return yield* Anthropic.WebhookEndpoint("Enforcement", {
            url: "https://hooks.example.com/anthropic",
            events: ["user_profile.enforcement_action_opened"],
            ...props,
          });
        });

      const endpoint = yield* stack.deploy(program({}));
      expect(endpoint.enabled).toBe(true);
      const firstSecret = Redacted.value(endpoint.signingSecret);
      expect(firstSecret.length).toBeGreaterThan(10);

      // Unchanged props plan nothing, and keep the secret.
      const plan = yield* stack.plan(program({}));
      expect(plan.resources.Enforcement?.action).toBe("noop");

      const changed = yield* stack.deploy(
        program({
          events: [
            "user_profile.enforcement_action_opened",
            "user_profile.enforcement_action_resolved",
          ],
          enabled: false,
        }),
      );
      expect(changed.webhookEndpointId).toBe(endpoint.webhookEndpointId);
      expect(changed.enabled).toBe(false);
      expect(Redacted.value(changed.signingSecret)).toBe(firstSecret);
      const observed = yield* betaOrganizations
        .getOrganizationWebhookEndpoint({
          webhook_endpoint_id: endpoint.webhookEndpointId,
          anthropicBeta: webhooksBeta,
        })
        .pipe(Anthropic.asOAuth);
      expect([...observed.enabled_events].sort()).toEqual([
        "user_profile.enforcement_action_opened",
        "user_profile.enforcement_action_resolved",
      ]);

      const rotated = yield* stack.deploy(program({ secretRotation: "2" }));
      expect(Redacted.value(rotated.signingSecret)).not.toBe(firstSecret);

      yield* stack.destroy();
      const gone = yield* betaOrganizations
        .getOrganizationWebhookEndpoint({
          webhook_endpoint_id: endpoint.webhookEndpointId,
          anthropicBeta: webhooksBeta,
        })
        .pipe(
          Effect.as(false),
          Effect.catchTag("NotFound", () => Effect.succeed(true)),
          Anthropic.asOAuth,
        );
      expect(gone).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

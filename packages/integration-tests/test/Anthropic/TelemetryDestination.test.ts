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

const telemetryBeta = ["telemetry-destinations-2026-08-11"];

test.provider.skipIf(!oauth)(
  "create a telemetry destination, change its headers and workspaces, disable and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: Partial<Anthropic.TelemetryDestinationProps>) =>
        Effect.gen(function* () {
          return yield* Anthropic.TelemetryDestination("Collector", {
            endpointUrl: "https://otel.example.com",
            workspaces: "all",
            ...props,
          });
        });

      const destination = yield* stack.deploy(
        program({ headers: { authorization: Redacted.make("Bearer one") } }),
      );
      expect(destination.enabled).toBe(true);
      expect(destination.headerNames).toEqual(["authorization"]);
      const get = betaOrganizations
        .getTelemetryDestination({
          destination_id: destination.destinationId,
          anthropicBeta: telemetryBeta,
        })
        .pipe(Anthropic.asOAuth);
      expect((yield* get).traces.content_mode).toBe("metadata_only");

      const plan = yield* stack.plan(
        program({ headers: { authorization: Redacted.make("Bearer one") } }),
      );
      expect(plan.resources.Collector?.action).toBe("noop");

      const changed = yield* stack.deploy(
        program({
          headers: { "x-api-key": Redacted.make("two") },
          contentMode: "content",
          enabled: false,
        }),
      );
      expect(changed.destinationId).toBe(destination.destinationId);
      expect(changed.headerNames).toEqual(["x-api-key"]);
      expect(changed.enabled).toBe(false);
      expect((yield* get).traces.content_mode).toBe("content");

      yield* stack.destroy();
      const gone = yield* get.pipe(
        Effect.as(false),
        Effect.catchTag("NotFound", () => Effect.succeed(true)),
      );
      expect(gone).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

// Runs everywhere: an Admin API key may read destinations, and nothing more.
test.provider(
  "writing a telemetry destination is refused to an Admin API key with OAuthTokenRequired",
  () =>
    Effect.gen(function* () {
      const listed = yield* betaOrganizations
        .listTelemetryDestinations({ anthropicBeta: telemetryBeta })
        .pipe(Effect.as("listed"), Anthropic.asAdmin);
      expect(listed).toBe("listed");
      const refused = yield* betaOrganizations
        .createTelemetryDestination({
          endpoint_url: "https://otel.example.com",
          workspaces: { type: "all" },
          anthropicBeta: telemetryBeta,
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

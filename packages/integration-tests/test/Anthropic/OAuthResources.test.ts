import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as betaOrganizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as tunnels from "@distilled.cloud/anthropic/unstable/beta_tunnels";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { TUNNEL_CA_PEM } from "./fixtures/tunnel-ca.ts";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

// RBAC groups, telemetry destinations, organization webhooks and MCP
// tunnels take an OAuth access token with the `org:admin` scope, from a
// browser sign-in (`ant auth login --admin`). These lifecycles run when one
// is in the profile or in ANTHROPIC_AUTH_TOKEN. What each answers to an API
// key is pinned in WorkloadIdentity.test.ts, which runs everywhere.
const oauth = !!process.env.ANTHROPIC_TEST_OAUTH;

const webhooksBeta = ["webhooks-2026-10-07"];
const telemetryBeta = ["telemetry-destinations-2026-08-11"];
const tunnelsBeta = ["mcp-tunnels-2026-06-22"];

/** A member of the organization who is not an admin, the same one on every run. */
const someMember = organizations.listUsers.items({}).pipe(
  Stream.filter((user) => user.role !== "admin"),
  Stream.runCollect,
  Effect.map((users) => Array.from(users).sort((a, b) => a.id.localeCompare(b.id))[0]),
  Anthropic.asAdmin,
);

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
  "create a group, rename it, change its members, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const user = yield* someMember;

      const program = (props: Anthropic.RbacGroupProps) =>
        Effect.gen(function* () {
          return yield* Anthropic.RbacGroup("Team", props);
        });

      const group = yield* stack.deploy(program({ members: [user.id] }));
      expect(group.members).toEqual([user.id]);
      const members = yield* organizations.listRbacGroupMembers
        .items({ rbac_group_id: group.rbacGroupId })
        .pipe(Stream.runCollect, Anthropic.asOAuth);
      expect(Array.from(members).map((member) => member.user_id)).toEqual([user.id]);

      const plan = yield* stack.plan(program({ members: [user.id] }));
      expect(plan.resources.Team?.action).toBe("noop");

      // A new name and no members update the same group in place.
      const renamed = yield* stack.deploy(program({ name: `${stack.stage}-team` }));
      expect(renamed.rbacGroupId).toBe(group.rbacGroupId);
      expect(renamed.members).toEqual([]);
      const observed = yield* organizations
        .getRbacGroup({ rbac_group_id: group.rbacGroupId })
        .pipe(Anthropic.asOAuth);
      expect(observed.name).toBe(`${stack.stage}-team`);

      yield* stack.destroy();
      const gone = yield* organizations.getRbacGroup({ rbac_group_id: group.rbacGroupId }).pipe(
        Effect.as(false),
        Effect.catchTag("NotFound", () => Effect.succeed(true)),
        Anthropic.asOAuth,
      );
      expect(gone).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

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

// A tunnel can be archived but never deleted, and an archived one stays
// listed. Each run of this case leaves one archived tunnel and certificate.
test.provider.skipIf(!oauth || !process.env.ANTHROPIC_TEST_TUNNELS)(
  "create a tunnel, trust a CA, rotate the token, and archive both",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (tokenRotation?: string) =>
        Effect.gen(function* () {
          const tunnel = yield* Anthropic.Tunnel("Internal", { tokenRotation });
          const certificate = yield* Anthropic.TunnelCertificate("InternalCa", {
            tunnel: tunnel.tunnelId,
            caCertificatePem: TUNNEL_CA_PEM,
          });
          return { tunnel, certificate };
        });

      const created = yield* stack.deploy(program());
      expect(created.tunnel.domain.length).toBeGreaterThan(0);
      const firstToken = Redacted.value(created.tunnel.tunnelToken);
      expect(firstToken.length).toBeGreaterThan(10);
      expect(created.certificate.tunnelId).toBe(created.tunnel.tunnelId);
      expect(created.certificate.fingerprint.length).toBeGreaterThan(10);

      const plan = yield* stack.plan(program());
      expect(plan.resources.Internal?.action).toBe("noop");
      expect(plan.resources.InternalCa?.action).toBe("noop");

      const rotated = yield* stack.deploy(program("2"));
      expect(rotated.tunnel.tunnelId).toBe(created.tunnel.tunnelId);
      expect(Redacted.value(rotated.tunnel.tunnelToken)).not.toBe(firstToken);

      yield* stack.destroy();
      const archived = yield* tunnels
        .getTunnel({ tunnel_id: created.tunnel.tunnelId, anthropicBeta: tunnelsBeta })
        .pipe(Anthropic.asOAuth);
      expect(archived.archived_at).not.toBeNull();
    }),
  { tags, timeout: 120_000 },
);

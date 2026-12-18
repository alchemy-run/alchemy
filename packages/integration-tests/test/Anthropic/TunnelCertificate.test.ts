import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as tunnels from "@distilled.cloud/anthropic/unstable/beta_tunnels";
import * as Effect from "effect/Effect";
import { TUNNEL_CA_PEM } from "./fixtures/tunnel-ca.ts";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];
const anthropicBeta = ["mcp-tunnels-2026-06-22"];

// Tunnels take an OAuth access token with the `org:admin` scope and an
// organization in the tunnels beta. One outside it answers even that token
// 403 "this credential may not manage tunnels" (seen 2026-12-18). A tunnel can be archived but never
// deleted, and an archived one stays listed: each run of the lifecycle
// leaves one archived tunnel behind.
const enabled = !!process.env.ANTHROPIC_TEST_OAUTH && !!process.env.ANTHROPIC_TEST_TUNNELS;

// Runs everywhere: an Admin API key is recognised and denied.
test.provider(
  "a tunnel's certificates are refused to an Admin API key with Forbidden",
  () =>
    Effect.gen(function* () {
      const refused = yield* tunnels
        .listTunnelCertificates({ tunnel_id: "tunnel_011CZkZDLs7fYzm1hXNPeRjv", anthropicBeta })
        .pipe(
          Effect.as("listed"),
          Effect.catchTag("Forbidden", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
      expect(refused).toBe("Forbidden");
    }),
  { tags, timeout: 60_000 },
);

test.provider.skipIf(!enabled)(
  "trust a CA on a tunnel, plan nothing for the same certificate, and archive it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const tunnel = yield* Anthropic.Tunnel("Internal", {});
        const certificate = yield* Anthropic.TunnelCertificate("InternalCa", {
          tunnel: tunnel.tunnelId,
          caCertificatePem: TUNNEL_CA_PEM,
        });
        return { tunnel, certificate };
      });

      const created = yield* stack.deploy(program);
      expect(created.certificate.tunnelId).toBe(created.tunnel.tunnelId);
      expect(created.certificate.fingerprint.length).toBeGreaterThan(10);

      const plan = yield* stack.plan(program);
      expect(plan.resources.InternalCa?.action).toBe("noop");

      yield* stack.destroy();
      const archived = yield* tunnels
        .getTunnelCertificate({
          tunnel_id: created.tunnel.tunnelId,
          certificate_id: created.certificate.certificateId,
          anthropicBeta,
        })
        .pipe(Anthropic.asOAuth);
      expect(archived.archived_at).not.toBeNull();
    }),
  { tags, timeout: 120_000 },
);

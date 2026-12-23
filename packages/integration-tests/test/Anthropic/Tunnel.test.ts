import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as tunnels from "@distilled.cloud/anthropic/unstable/beta_tunnels";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];
const anthropicBeta = ["mcp-tunnels-2026-06-22"];

// Tunnels take an OAuth access token with the `org:admin` scope and an
// organization in the tunnels beta. One outside it answers even that token
// 403 "this credential may not manage tunnels" (seen 2026-12-18). A tunnel can be archived but never
// deleted, and an archived one stays listed: each run of the lifecycle
// leaves one archived tunnel behind.
const enabled = !!process.env.ANTHROPIC_TEST_OAUTH && !!process.env.ANTHROPIC_TEST_TUNNELS;

// Runs everywhere. Neither kind of API key reaches the tunnel operations: a
// workspace key is not accepted at all, and an admin key is recognised and
// denied.
test.provider(
  "tunnels refuse a workspace API key with Unauthorized and an Admin API key with Forbidden",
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

test.provider.skipIf(!enabled)(
  "create a tunnel, rotate its token, and archive it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (tokenRotation?: string) =>
        Effect.gen(function* () {
          return yield* Anthropic.Tunnel("Internal", { tokenRotation });
        });

      const created = yield* stack.deploy(program());
      expect(created.domain.length).toBeGreaterThan(0);
      const firstToken = Redacted.value(created.tunnelToken);
      expect(firstToken.length).toBeGreaterThan(10);

      const plan = yield* stack.plan(program());
      expect(plan.resources.Internal?.action).toBe("noop");

      const rotated = yield* stack.deploy(program("2"));
      expect(rotated.tunnelId).toBe(created.tunnelId);
      expect(Redacted.value(rotated.tunnelToken)).not.toBe(firstToken);

      yield* stack.destroy();
      const archived = yield* tunnels
        .getTunnel({ tunnel_id: created.tunnelId, anthropicBeta })
        .pipe(Anthropic.asOAuth);
      expect(archived.archived_at).not.toBeNull();
    }),
  { tags, timeout: 120_000 },
);

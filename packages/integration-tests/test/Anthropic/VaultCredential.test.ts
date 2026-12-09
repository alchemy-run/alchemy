import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as vaults from "@distilled.cloud/anthropic/unstable/beta_vaults";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: Anthropic.providers() });

const anthropicBeta = ["managed-agents-2026-04-01"];

const getCredential = (vaultId: string, credentialId: string) =>
  vaults.getCredential({ vault_id: vaultId, credential_id: credentialId, anthropicBeta }).pipe(
    Effect.map((credential): vaults.BetaManagedAgentsCredential | undefined =>
      credential.archived_at === null ? credential : undefined,
    ),
    Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
  );

test.provider(
  "create, rotate, re-scope, replace and delete vault credentials",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: {
        token: string;
        mcpServerUrl: string;
        allowedHosts: string[];
        metadata?: Record<string, string>;
      }) =>
        Effect.gen(function* () {
          const vault = yield* Anthropic.Vault("Team", {});
          const bearer = yield* Anthropic.VaultCredential("Docs", {
            vault: vault.vaultId,
            auth: {
              type: "static_bearer",
              mcpServerUrl: options.mcpServerUrl,
              token: Redacted.make(options.token),
            },
            metadata: options.metadata,
          });
          const github = yield* Anthropic.VaultCredential("GitHub", {
            vault: vault.vaultId,
            name: "github",
            auth: {
              type: "environment_variable",
              secretName: "GITHUB_TOKEN",
              secretValue: Redacted.make("ghp_first"),
              networking: { type: "limited", allowedHosts: options.allowedHosts },
            },
          });
          return { vault, bearer, github };
        });

      const first = {
        token: "first",
        mcpServerUrl: "https://mcp.example.com/mcp",
        allowedHosts: ["api.github.com"],
        metadata: { team: "agents" },
      };
      const created = yield* stack.deploy(program(first));
      const { vaultId } = created.vault;
      expect(created.bearer.credentialId).toMatch(/^vcrd_/);
      expect(created.bearer.type).toBe("static_bearer");
      expect(created.github.type).toBe("environment_variable");
      expect(created.github.name).toBe("github");
      const bearer = yield* getCredential(vaultId, created.bearer.credentialId);
      expect(bearer?.auth).toMatchObject({ mcp_server_url: "https://mcp.example.com/mcp" });
      expect(bearer?.metadata["alchemy::id"]).toBe("Docs");
      // The secret never comes back.
      expect(JSON.stringify(bearer)).not.toContain("first");
      const github = yield* getCredential(vaultId, created.github.credentialId);
      expect(github?.auth).toMatchObject({
        secret_name: "GITHUB_TOKEN",
        networking: { type: "limited", allowed_hosts: ["api.github.com"] },
        injection_location: { header: true, body: true },
      });

      const plan = yield* stack.plan(program(first));
      expect(plan.resources.Docs.action).toBe("noop");
      expect(plan.resources.GitHub.action).toBe("noop");

      // A new token and new hosts update both credentials in place.
      const rotated = yield* stack.deploy(
        program({
          ...first,
          token: "second",
          allowedHosts: ["api.github.com", "uploads.github.com"],
        }),
      );
      expect(rotated.bearer.credentialId).toBe(created.bearer.credentialId);
      expect(rotated.github.credentialId).toBe(created.github.credentialId);
      const rescoped = yield* getCredential(vaultId, created.github.credentialId);
      expect(rescoped?.auth).toMatchObject({
        networking: { allowed_hosts: ["api.github.com", "uploads.github.com"] },
      });
      const rotatedBearer = yield* getCredential(vaultId, created.bearer.credentialId);
      expect(rotatedBearer?.updated_at).not.toBe(bearer?.updated_at);

      // The MCP server URL is fixed at creation: a new one replaces the credential.
      const replaced = yield* stack.deploy(
        program({ ...first, token: "second", mcpServerUrl: "https://mcp.example.org/mcp" }),
      );
      expect(replaced.bearer.credentialId).not.toBe(created.bearer.credentialId);
      expect(yield* getCredential(vaultId, created.bearer.credentialId)).toBeUndefined();
      const replacement = yield* getCredential(vaultId, replaced.bearer.credentialId);
      expect(replacement?.auth).toMatchObject({ mcp_server_url: "https://mcp.example.org/mcp" });

      yield* stack.destroy();
      expect(yield* getCredential(vaultId, replaced.bearer.credentialId)).toBeUndefined();
      expect(yield* getCredential(vaultId, created.github.credentialId)).toBeUndefined();
    }),
  { tags: ["provider:anthropic", "provider:anthropic:vault-credential", "live"], timeout: 120_000 },
);

// Workload authorization grants are in beta by request. Set
// ANTHROPIC_TEST_WAG=1 for an organization that has access.
const hasWorkloadGrants = !!process.env.ANTHROPIC_TEST_WAG;

test.provider.skipIf(hasWorkloadGrants)(
  "a wag credential is refused for an organization without access",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { vaultId } = yield* stack.deploy(Anthropic.Vault("Grants", {}));
      const refused = yield* vaults
        .createCredential({
          anthropicBeta,
          vault_id: vaultId,
          auth: { type: "wag", mcp_server_url: "https://mcp.example.com/mcp" },
        })
        .pipe(Effect.flip);
      expect(refused._tag).toBe("BadRequest");
      expect(refused.message).toContain("auth.wag");

      yield* stack.destroy();
    }),
  { tags: ["provider:anthropic", "provider:anthropic:vault-credential", "live"], timeout: 60_000 },
);

test.provider.skipIf(!hasWorkloadGrants)(
  "create, re-scope by replacement and delete a wag credential",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (scope: string) =>
        Effect.gen(function* () {
          const vault = yield* Anthropic.Vault("Grants", {});
          const tickets = yield* Anthropic.VaultCredential("Tickets", {
            vault: vault.vaultId,
            auth: { type: "wag", mcpServerUrl: "https://mcp.example.com/mcp", scope },
          });
          return { vault, tickets };
        });

      const created = yield* stack.deploy(program("tickets:read"));
      const { vaultId } = created.vault;
      expect(created.tickets.type).toBe("wag");
      expect(created.tickets.issuer).toMatch(/^https:\/\/identity\.anthropic\.com\/issuers\/iss_/);
      const live = yield* getCredential(vaultId, created.tickets.credentialId);
      expect(live?.auth).toMatchObject({
        type: "wag",
        mcp_server_url: "https://mcp.example.com/mcp",
        scope: "tickets:read",
        issuer: created.tickets.issuer,
      });

      const plan = yield* stack.plan(program("tickets:read"));
      expect(plan.resources.Tickets.action).toBe("noop");

      // Nothing in a wag credential can change in place.
      const replaced = yield* stack.deploy(program("tickets:read tickets:write"));
      expect(replaced.tickets.credentialId).not.toBe(created.tickets.credentialId);
      expect(replaced.tickets.issuer).toBe(created.tickets.issuer);
      expect(yield* getCredential(vaultId, created.tickets.credentialId)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* getCredential(vaultId, replaced.tickets.credentialId)).toBeUndefined();
    }),
  { tags: ["provider:anthropic", "provider:anthropic:vault-credential", "live"], timeout: 120_000 },
);

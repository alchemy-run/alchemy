import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as agents from "@distilled.cloud/anthropic/unstable/beta_agents";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const anthropicBeta = ["managed-agents-2026-04-01"];

test.provider(
  "create, update, clear and archive an agent",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (system: string | undefined, metadata: Record<string, string>) =>
        Effect.gen(function* () {
          return yield* Anthropic.Agent("Coder", {
            model: "claude-haiku-4-5",
            description: "Writes code",
            system,
            tools: [
              {
                type: "agent_toolset_20260401",
                configs: [{ name: "web_fetch", enabled: false }],
              },
              {
                type: "custom",
                name: "lookup_order",
                description: "Look up an order by its id and return its status.",
                inputSchema: {
                  type: "object",
                  properties: { order_id: { type: "string" } },
                  required: ["order_id"],
                },
              },
              { type: "mcp_toolset", mcpServerName: "docs" },
            ],
            mcpServers: [{ type: "url", name: "docs", url: "https://mcp.example.com/mcp" }],
            metadata,
          });
        });

      const created = yield* stack.deploy(
        program("You are a helpful coding assistant.", { team: "agents" }),
      );
      expect(created.agentId).toMatch(/^agent_/);
      expect(created.version).toBe(1);
      expect(created.model).toBe("claude-haiku-4-5");
      const observed = yield* agents.getAgent({ agent_id: created.agentId, anthropicBeta });
      expect(observed.system).toBe("You are a helpful coding assistant.");
      expect(observed.description).toBe("Writes code");
      expect(observed.metadata["alchemy::id"]).toBe("Coder");
      expect(observed.metadata.team).toBe("agents");
      expect(observed.tools.map((tool) => tool.type)).toEqual([
        "agent_toolset_20260401",
        "custom",
        "mcp_toolset",
      ]);
      expect(observed.mcp_servers).toEqual([
        { type: "url", name: "docs", url: "https://mcp.example.com/mcp" },
      ]);
      const custom = observed.tools.find((tool) => tool.type === "custom");
      // The JSON Schema's own keys are not renamed.
      expect(JSON.stringify(custom)).toContain("order_id");

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        program("You are a helpful coding assistant.", { team: "agents" }),
      );
      expect(plan.resources.Coder.action).toBe("noop");

      // A metadata-only change keeps the configuration, and the same agent.
      const relabelled = yield* stack.deploy(
        program("You are a helpful coding assistant.", { team: "infra" }),
      );
      expect(relabelled.agentId).toBe(created.agentId);
      expect(relabelled.metadata).toEqual({ team: "infra" });

      // Dropping the system prompt clears it and stores a new version.
      const cleared = yield* stack.deploy(program(undefined, { team: "infra" }));
      expect(cleared.agentId).toBe(created.agentId);
      expect(cleared.version).toBeGreaterThan(relabelled.version);
      const after = yield* agents.getAgent({ agent_id: created.agentId, anthropicBeta });
      expect(after.system).toBeNull();
      expect(after.tools.length).toBe(3);

      // Agents cannot be deleted: destroy archives.
      yield* stack.destroy();
      const archived = yield* agents.getAgent({ agent_id: created.agentId, anthropicBeta });
      expect(archived.archived_at).not.toBeNull();
    }),
  { tags: ["provider:anthropic", "provider:anthropic:agent", "live"], timeout: 120_000 },
);

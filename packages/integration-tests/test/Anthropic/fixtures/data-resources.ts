import * as Anthropic from "@alchemy.run/anthropic";
import * as Effect from "effect/Effect";

/** The agent the fixture reads and runs. */
export const DataAgent = Anthropic.Agent("DataAgent", {
  model: "claude-haiku-4-5",
  system: "Reply with exactly the word the user asks for, and nothing else.",
  // Mounting a file into a session needs the built-in `read` tool.
  tools: [{ type: "agent_toolset_20260401" }],
});

/** A cloud environment for the fixture's sessions and deployment. */
export const DataEnvironment = Anthropic.Environment("DataEnvironment", {});

/** A self-hosted environment: its sessions queue as work for the fixture to poll. */
export const DataFleet = Anthropic.Environment("DataFleet", { type: "self_hosted" });

/** The memory store whose history the fixture reads. */
export const DataMemory = Anthropic.MemoryStore("DataMemory", {
  description: "Scratch space for the data bindings fixture.",
});

/** The vault the fixture writes credentials into. */
export const DataVault = Anthropic.Vault("DataVault", {});

/** The skill the fixture reads. */
export const DataSkill = Anthropic.Skill("DataSkill", {
  files: {
    "SKILL.md":
      "---\nname: data-bindings\ndescription: Answers with pong. Use when asked to ping.\n---\n\nAnswer pong.\n",
  },
});

/** A deployment with no schedule: it runs only when the fixture asks. */
export const DataDeployment = Effect.gen(function* () {
  const agent = yield* DataAgent;
  const environment = yield* DataEnvironment;
  return yield* Anthropic.Deployment("DataDeployment", {
    agent: agent.agentId,
    environment: environment.environmentId,
    initialEvents: [{ type: "user.message", content: [{ type: "text", text: "Say pong." }] }],
    // A quarter of list-price usage is more than one short reply costs.
    budget: { type: "limit", maxListCost: { currency: "USD", amount: "25" } },
  });
});

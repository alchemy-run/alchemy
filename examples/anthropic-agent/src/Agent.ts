// src/Agent.ts
import * as Anthropic from "@alchemy.run/anthropic";
import * as Effect from "effect/Effect";

/** What the agent remembers from one session to the next. */
export const Notes = Anthropic.MemoryStore("Notes", {
  description: "Decisions and preferences the writer should keep to.",
});

/** The container each session runs in. It may reach nothing outside. */
export const Sandbox = Anthropic.Environment("Sandbox", {
  networking: { type: "limited", allowedHosts: [] },
});

/** The agent: a model, a system prompt, the built-in tools and one skill. */
export const Writer = Effect.gen(function* () {
  // Instructions the agent loads when a task calls for them.
  const releaseNotes = yield* Anthropic.Skill("ReleaseNotes", { dir: "./skills/release-notes" });
  return yield* Anthropic.Agent("Writer", {
    model: "claude-haiku-4-5",
    system: "You write short, plain release notes. Answer with the notes alone.",
    tools: [{ type: "agent_toolset_20260401" }],
    skills: [{ type: "custom", skillId: releaseNotes.skillId }],
  });
});

import * as Anthropic from "@alchemy.run/anthropic";

/** The agent the fixture starts sessions of. */
export const BindingAgent = Anthropic.Agent("BindingAgent", {
  model: "claude-haiku-4-5",
  system: "Reply with exactly the word the user asks for, and nothing else.",
});

/** The environment the fixture's sessions run in. */
export const BindingEnvironment = Anthropic.Environment("BindingEnvironment", {});

/** The memory store the fixture reads and writes. */
export const BindingMemory = Anthropic.MemoryStore("BindingMemory", {
  description: "Scratch space for the bindings fixture.",
});

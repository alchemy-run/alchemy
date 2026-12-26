import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";

export class Smart extends AI.Model<Smart>()("smart") {}

// A Bedrock inference profile. Enable the model under "Model access" in the
// Bedrock console of the account you deploy to.
export const SmartLive = AIAWS.Model(Smart, {
  model: "us.anthropic.claude-haiku-5-5",
  contextWindow: 200_000,
});

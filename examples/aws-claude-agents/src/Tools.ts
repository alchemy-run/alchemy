import * as AWS from "@alchemy.run/aws";

/**
 * Where Claude's own tools run: one container per session, on an AgentCore
 * Runtime. Every command the model runs there can use this runtime's role,
 * which is granted nothing beyond what the tool runner itself needs.
 */
export const Tools = AWS.Bedrock.ToolRunner("Tools", {
  packages: ["git", "ripgrep"],
});

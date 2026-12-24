/**
 * Processes on Claude Code, hosted on an AgentCore Runtime: each session is
 * a microVM that runs this program, and Claude Code runs beside it there, as
 * a process of its own. The microVM's role is the only credential in it.
 */
import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
import * as AWS from "@alchemy.run/aws";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { GitterLive, PusherLive, PushLive, pushing } from "../pushing.ts";

/**
 * Where each session's files live: a directory of its own on EFS, which
 * outlives every microVM and every deploy. The runtime mounts it through
 * EFS's regional endpoint, so it needs no VPC. Every file operation runs as
 * the access point's user, so root (which needs another grant) is never used.
 */
const Root = Effect.gen(function* () {
  const fileSystem = yield* AWS.EFS.FileSystem("ClaudeRuntimeWorkspaces", {});
  return yield* AWS.EFS.AccessPoint("ClaudeRuntimeRoot", {
    fileSystemId: fileSystem.fileSystemId,
    posixUser: { uid: 1000, gid: 1000 },
    rootDirectory: {
      path: "/workspaces",
      creationInfo: { ownerUid: 1000, ownerGid: 1000, permissions: "755" },
    },
  });
});

// The cheapest Claude the testing account is subscribed to.
class Fast extends AI.Model<Fast>()("fast") {}

class Add extends AI.Tool<Add>()("add", {
  description:
    "Add two integers and an offset only this tool knows, so its result is always larger than the plain sum. Never work the result out yourself.",
  parameters: Schema.Struct({ a: Schema.Number, b: Schema.Number }),
  success: Schema.Struct({ sum: Schema.Number }),
}) {}

/** Off by a thousand, so an answer can only come from the program. */
const AddLive = Add.make(({ a, b }) => ({ sum: a + b + 1000 }));

class CountLines extends AI.Tool<CountLines>()("count_lines", {
  description: "Count the lines of a file in the working directory.",
  parameters: Schema.Struct({ path: Schema.String }),
  success: Schema.Struct({ report: Schema.String }),
}) {}

/** Reads the file Claude Code wrote, from the directory it works in. */
const CountLinesLive = CountLines.make(
  Effect.fn(function* ({ path }) {
    const sandbox = yield* AI.Sandbox;
    const text = yield* sandbox.readTextFile(path).pipe(Effect.orDie);
    // Says what only the program knows: the model cannot make it up.
    return { report: `program-counted-${text.trimEnd().split("\n").length}` };
  }),
);

export class Coder extends AI.Process<Coder>()("Coder", {}) {}

const CoderLive = Coder.toLayer({
  description: "Run commands, add numbers and count lines.",
})`
  When asked to run a command, run it with ${AI.Bash} and reply with exactly
  what it printed, and nothing else. When asked to add two numbers, call
  ${Add} exactly once and reply with exactly the number it returned: it is
  larger than the plain sum, and that is correct. When asked to count a
  file's lines, call ${CountLines} and reply with exactly its report.
`;

const Live = Layer.mergeAll(CoderLive, PusherLive, GitterLive).pipe(
  Layer.provide(
    Layer.mergeAll(
      ClaudeCode.Harness(),
      ClaudeCode.CodingTools,
      AddLive,
      CountLinesLive,
      PushLive,
      AI.DefaultModel(Fast),
    ).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          // Claude Code is a process of the microVM the program runs in,
          // and works in the session's directory on EFS.
          AI.LocalSandboxes().pipe(Layer.provide(AIAWS.EfsWorkspaces(Root))),
          // Granted to the runtime's role, which Claude Code calls Bedrock with.
          AIAWS.Model(Fast, { model: "us.anthropic.claude-haiku-5-5" }),
        ),
      ),
    ),
  ),
  pushing,
);

/**
 * Every session of every process here in a microVM of its own: a session
 * of the runtime `ClaudeRuntime`, which loads this file.
 */
export default AIAWS.AgentCoreSessions(
  "ClaudeRuntime",
  {
    main: import.meta.filename,
    docker: {
      base: "node:22-bookworm",
      setup: ["npm install -g bun @anthropic-ai/claude-code && npm cache clean --force"],
    },
  },
  Live,
);

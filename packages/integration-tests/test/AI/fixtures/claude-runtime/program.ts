/**
 * Processes on Claude Code, hosted on an AgentCore Runtime: each session of
 * the runtime is a microVM that runs this program, and Claude Code runs
 * beside it there, as a process of its own. The microVM's role is the only
 * credential in it.
 */
import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Gitter, GitterLive, Pusher, PusherLive, PushLive, pushing } from "../pushing.ts";

/** Where the runtime keeps a session's files across its microVMs. */
const WORKSPACE = "/mnt/workspace";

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

class Coder extends AI.Process<Coder>()("Coder", {}) {}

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
          // Claude Code is a process of the microVM the program runs in.
          AI.LocalSandboxes({ directory: WORKSPACE }),
          // Granted to the runtime's role, which Claude Code calls Bedrock with.
          AIAWS.Model(Fast, { model: "us.anthropic.claude-haiku-5-5" }),
        ),
      ),
    ),
  ),
  pushing,
);

export class ClaudeRuntime extends AgentCore.Runtime<ClaudeRuntime>()("ClaudeRuntime") {}

export default ClaudeRuntime.make(
  {
    main: import.meta.filename,
    docker: {
      base: "node:22-bookworm",
      setup: ["npm install -g bun @anthropic-ai/claude-code"],
    },
    // Mounts need the second platform version.
    platformVersion: "V2",
    filesystemConfigurations: [{ sessionStorage: { mountPath: WORKSPACE } }],
  },
  Effect.gen(function* () {
    const processes = {
      Coder: yield* Coder,
      Pusher: yield* Pusher,
      Gitter: yield* Gitter,
    };

    return {
      // An invocation arrives as `POST /invocations`, in the microVM of its session.
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { path, query } = (yield* request.json) as {
          path: string;
          query: Record<string, string>;
        };
        const [name, action] = path.split("/");
        const process = processes[name as keyof typeof processes];
        if (process === undefined) return HttpServerResponse.text("not found", { status: 404 });
        const key = query.session ?? "";
        const session = process.get(key);

        if (action === "prompt") {
          return yield* HttpServerResponse.json(yield* session.prompt(query.text!));
        }
        if (action === "history") {
          return yield* HttpServerResponse.json(yield* session.history({ take: 200 }));
        }
        if (action === "delete") {
          yield* process.delete(key);
          return yield* HttpServerResponse.json(yield* session.history());
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        Effect.catchTag("HarnessError", (error) =>
          HttpServerResponse.json({ error: error.message }, { status: 502 }),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(Live)),
);

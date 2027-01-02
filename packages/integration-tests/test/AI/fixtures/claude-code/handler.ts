import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import path from "pathe";
import {
  Metered,
  MeterLive,
  StandingLive,
  TellerLive,
  tellerRoutes,
  WhoAmILive,
} from "../acting.ts";
import { Gitter, GitterLive, Pusher, PusherLive, PushLive, pushing } from "../pushing.ts";
import { stopping } from "../stopping.ts";

const main = path.resolve(import.meta.dirname, "handler.ts");

/**
 * A sandbox with Claude Code in it, whose role may call Claude on Bedrock.
 * Its working directory is on session storage, where Claude Code keeps its
 * own session file.
 */
const Base = Bedrock.ToolRunner("ClaudeCodeBase", {
  packages: ["nodejs", "npm", "git"],
  setup: ["npm install -g @anthropic-ai/claude-code"],
  policyStatements: [
    {
      Effect: "Allow",
      Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      Resource: [
        "arn:aws:bedrock:*:*:inference-profile/*.anthropic.*",
        "arn:aws:bedrock:*::foundation-model/anthropic.*",
      ],
    },
  ],
});

// The cheapest Claude the testing account is subscribed to.
class Fast extends AI.Model<Fast>()("fast") {}

class Add extends AI.Tool<Add>()("add", {
  description:
    "Add two integers and an offset only this tool knows, so its result is always larger than the plain sum. Never work the result out yourself.",
  parameters: Schema.Struct({ a: Schema.Number, b: Schema.Number }),
  success: Schema.Struct({ sum: Schema.Number }),
}) {}

/** Off by a thousand, so an answer can only come from the host. */
const AddLive = Add.make(({ a, b }) => ({ sum: a + b + 1000 }));

class Triple extends AI.Tool<Triple>()("triple", {
  description: "Multiply an integer by three.",
  parameters: Schema.Struct({ n: Schema.Number }),
  success: Schema.Struct({ product: Schema.Number }),
}) {}

const TripleLive = Triple.make(({ n }) => ({ product: n * 3 }));

class CountLines extends AI.Tool<CountLines>()("count_lines", {
  description: "Count the lines of a file in the working directory.",
  parameters: Schema.Struct({ path: Schema.String }),
  success: Schema.Struct({ report: Schema.String }),
}) {}

/** Runs in the host, and reads the file from the sandbox Claude Code works in. */
const CountLinesLive = CountLines.make(
  Effect.fn(function* ({ path }) {
    const sandbox = yield* AI.Sandbox;
    const text = yield* sandbox.readTextFile(path).pipe(Effect.orDie);
    // Says what only the host knows: the model cannot make it up.
    return { report: `host-counted-${text.trimEnd().split("\n").length}` };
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

class Planner extends AI.Process<Planner>()("Planner", {}) {}

const PlannerLive = Planner.toLayer({
  description: "Compute with programs.",
})`
  Arithmetic is done only in a program, with ${AI.CodeMode(Add, Triple)}: write
  one program that makes every call the question needs, and reply with
  exactly the number it returned. The results are not what you would work
  out yourself, and they are correct.
`;

const Live = Layer.mergeAll(CoderLive, PlannerLive, TellerLive, PusherLive, GitterLive).pipe(
  Layer.provide(
    Layer.mergeAll(
      ClaudeCode.Harness(),
      ClaudeCode.CodingTools,
      AI.CodeModeAsync.pipe(Layer.provide(AI.EvalQuickJS())),
      AddLive,
      TripleLive,
      CountLinesLive,
      PushLive,
      WhoAmILive,
      // The tool's check runs where the process does.
      StandingLive,
      AI.DefaultModel(Fast),
    ).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          // Session storage, mounted on the runtime the sandboxes are sessions of.
          AIAWS.AgentCoreSandboxes(Base).pipe(
            Layer.provide(AIAWS.AgentCoreWorkspaces({ path: "/mnt/workspace" })),
          ),
          AIAWS.Model(Fast, { model: "us.anthropic.claude-haiku-5-5" }),
          // The model's check and meter run where the model is provided.
          AIAWS.Model(Metered, { model: "us.anthropic.claude-haiku-5-5" }).pipe(
            Layer.provide(Layer.mergeAll(StandingLive, MeterLive)),
          ),
        ),
      ),
    ),
  ),
  pushing,
);

export class ClaudeCodeFunction extends Lambda.Function<Lambda.Function>()("ClaudeCodeFunction") {}

export default ClaudeCodeFunction.make(
  {
    main,
    functionUrl: true,
    // One request waits for a whole turn of Claude Code.
    timeout: Duration.minutes(5),
    memorySize: 1024,
    // `AI.EvalQuickJS` loads QuickJS's WebAssembly from the package's own files.
    build: { install: ["@earendil-works/pi-codemode"] },
  },
  Effect.gen(function* () {
    const processes = {
      Coder: yield* Coder,
      Planner: yield* Planner,
      Pusher: yield* Pusher,
      Gitter: yield* Gitter,
    };
    const teller = yield* tellerRoutes;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        const told = yield* teller(url);
        if (told !== undefined) return yield* HttpServerResponse.json(told);
        const [, name, action] = url.pathname.split("/");
        const process = processes[name as keyof typeof processes];
        if (process === undefined) return HttpServerResponse.text("not found", { status: 404 });
        const key = url.searchParams.get("session") ?? "";
        const session = process.get(key);

        if (action === "prompt") {
          return yield* HttpServerResponse.json(
            yield* session.prompt(url.searchParams.get("text")!),
          );
        }
        if (action === "stop") {
          return yield* HttpServerResponse.json(
            yield* stopping(session, url.searchParams.get("text")!, url.searchParams.get("next")!),
          );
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
        Effect.catchTag(
          ["TurnFailed", "TurnCancelled", "MaxTurnRequests", "HarnessError"],
          (error) => HttpServerResponse.json({ error: error.message }, { status: 502 }),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(Live)),
);

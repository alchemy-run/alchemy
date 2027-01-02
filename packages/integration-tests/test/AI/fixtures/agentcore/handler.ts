import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as DynamoDB from "@alchemy.run/aws/DynamoDB";
import { Role } from "@alchemy.run/aws/IAM/Role";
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
import { Pusher, PusherLive, PushLive, pushing } from "../pushing.ts";
import { stopping } from "../stopping.ts";

const main = path.resolve(import.meta.dirname, "handler.ts");

// The cheapest Claude the testing account is subscribed to.
const MODEL = "us.anthropic.claude-haiku-5-5";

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

/** Runs in the host, and reads the file from the microVM the harness's shell works in. */
const CountLinesLive = CountLines.make(
  Effect.fn(function* ({ path }) {
    const sandbox = yield* AI.Sandbox;
    const text = yield* sandbox.readTextFile(path).pipe(Effect.orDie);
    // Says what only the host knows: the model cannot make it up.
    return { report: `host-counted-${text.trimEnd().split("\n").length}` };
  }),
);

class Worker extends AI.Process<Worker>()("Worker", {}) {}

const WorkerLive = Worker.toLayer({
  description: "Add numbers and run commands.",
})`
  When asked to add two numbers, call ${Add} exactly once and reply with
  exactly the number it returned: it is larger than the plain sum, and that
  is correct. When asked to run a command, run it with ${AI.Bash} and reply
  with exactly what it printed, and nothing else. When asked to count a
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

/** The one harness every process here runs on. Each turn names its own prose and tools. */
const Agent = Effect.gen(function* () {
  const role = yield* Role("AgentRole", {
    assumeRolePolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "bedrock-agentcore.amazonaws.com" },
          Action: ["sts:AssumeRole"],
        },
      ],
    },
    inlinePolicies: {
      agent: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
            Resource: [
              "arn:aws:bedrock:*:*:inference-profile/*.anthropic.*",
              "arn:aws:bedrock:*::foundation-model/anthropic.*",
            ],
          },
          // The memory the service makes for the harness, which each turn reads and writes.
          {
            Effect: "Allow",
            Action: ["bedrock-agentcore:*"],
            Resource: ["arn:aws:bedrock-agentcore:*:*:memory/*"],
          },
          {
            Effect: "Allow",
            Action: [
              "logs:CreateLogGroup",
              "logs:CreateLogStream",
              "logs:PutLogEvents",
              "logs:DescribeLogStreams",
              "logs:DescribeLogGroups",
            ],
            Resource: ["*"],
          },
        ],
      },
    },
  });
  return yield* AgentCore.Harness("Agent", {
    executionRoleArn: role.roleArn,
    model: { bedrockModelConfig: { modelId: MODEL } },
    systemPrompt: "Answer briefly.",
    maxIterations: 8,
    timeoutSeconds: 180,
  });
});

const Sessions = DynamoDB.Table("AgentSessions", {
  partitionKey: "pk",
  attributes: { pk: "S" },
});

const Live = Layer.mergeAll(WorkerLive, PlannerLive, TellerLive, PusherLive).pipe(
  Layer.provide(
    Layer.mergeAll(
      AIAWS.AgentCoreCodingTools,
      AIAWS.TableStorage(Sessions),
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
          AIAWS.AgentCoreHarness({ agent: Agent }),
          AIAWS.Model(Fast, { model: MODEL }),
          // The model's check and meter run where the model is provided.
          AIAWS.Model(Metered, { model: MODEL }).pipe(
            Layer.provide(Layer.mergeAll(StandingLive, MeterLive)),
          ),
        ),
      ),
    ),
  ),
  pushing,
);

export class AgentCoreHarnessFunction extends Lambda.Function<Lambda.Function>()(
  "AgentCoreHarnessFunction",
) {}

export default AgentCoreHarnessFunction.make(
  {
    main,
    functionUrl: true,
    // One request waits for a whole turn: a microVM start, then the model's steps.
    timeout: Duration.minutes(5),
    memorySize: 1024,
    // `AI.EvalQuickJS` loads QuickJS's WebAssembly from the package's own files.
    build: { install: ["@earendil-works/pi-codemode"] },
  },
  Effect.gen(function* () {
    const processes = { Worker: yield* Worker, Planner: yield* Planner, Pusher: yield* Pusher };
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

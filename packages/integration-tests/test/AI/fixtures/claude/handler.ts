import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as DynamoDB from "@alchemy.run/aws/DynamoDB";
import * as IAM from "@alchemy.run/aws/IAM";
import * as Lambda from "@alchemy.run/aws/Lambda";
import { Stage } from "alchemy/Stage";
import { McpClient, McpProtocol } from "effect/ai";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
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
import ClaudeMcpFunctionLive, { ClaudeMcpFunction } from "./mcp.ts";

const main = path.resolve(import.meta.dirname, "handler.ts");

// The cheapest Claude the testing account is subscribed to.
class Fast extends AI.Model<Fast>()("fast") {}

class Add extends AI.Tool<Add>()("add", {
  description:
    "Add two integers and an offset only this tool knows, so its result is always larger than the plain sum. Never work the result out yourself.",
  parameters: Schema.Struct({ a: Schema.Number, b: Schema.Number }),
  success: Schema.Struct({ sum: Schema.Number }),
}) {}

/** Off by a thousand, so an answer can only come from the tool. */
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

/** Runs in the host, and reads the file from the session's container. */
const CountLinesLive = CountLines.make(
  Effect.fn(function* ({ path }) {
    const sandbox = yield* AI.Sandbox;
    const text = yield* sandbox.readTextFile(path).pipe(Effect.orDie);
    const { stdout } = yield* sandbox.exec(["id", "-u"]).pipe(Effect.orDie);
    // Says what only the host knows: the model cannot make it up.
    return { report: `host-counted-${text.trimEnd().split("\n").length}-as-${stdout.trim()}` };
  }),
);

class Codes extends AI.McpServer<Codes>()("codes") {}

/** The server is another Function, reached at its URL from the host. */
const CodesLive = Layer.unwrap(
  Effect.gen(function* () {
    const server = yield* ClaudeMcpFunction;
    const url = yield* server.functionUrl;
    return Codes.layer(
      Layer.unwrap(
        Effect.map(url, (base) =>
          McpClient.layerHttp({
            name: "claude-test",
            version: "1.0.0",
            protocol: McpProtocol.v2026_07_28,
            url: `${String(base).replace(/\/+$/, "")}/mcp`,
          }).pipe(Layer.provide(FetchHttpClient.layer)),
        ),
      ),
    );
  }),
).pipe(Layer.provide(ClaudeMcpFunctionLive));

class Worker extends AI.Process<Worker>()("Worker", {}) {}

const WorkerLive = Worker.toLayer({
  description: "Add numbers and run commands.",
})`
  When asked to add two numbers, call ${Add} exactly once and reply with
  exactly the number it returned: it is larger than the plain sum, and that
  is correct. When asked to run a command, run it with ${AI.Bash} and reply
  with exactly what it printed. When asked to count a file's lines, call
  ${CountLines} and reply with exactly its report.
`;

class Planner extends AI.Process<Planner>()("Planner", {}) {}

const PlannerLive = Planner.toLayer({
  description: "Compute with programs, and look codes up.",
})`
  Arithmetic is done only in a program, with ${AI.CodeMode(Add, Triple)}: write
  one program that makes every call the question needs, and reply with
  exactly the number it returned. The results are not what you would work
  out yourself, and they are correct.

  When asked for a word's code, look it up with ${Codes} and reply with
  exactly the code.
`;

// `git` is not in the image as AWS builds it: the test finds it there.
export const ToolRunner = Effect.gen(function* () {
  // Each session is named for itself, on the role every session shares.
  const stage = yield* Stage;
  const agents = yield* IAM.WorkloadIdentityProvider("ClaudeAgents", {
    // An account's providers each have a trust domain of their own.
    trustDomain: `claude.${stage
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(-40)
      .replace(/^-+|-+$/g, "")}.alchemy.test`,
  });
  const perSession = yield* IAM.WorkloadIdentityTemplate("ClaudePerSession", {
    workloadIdentityProviderArn: agents.workloadIdentityProviderArn,
    definition: "bedrock-agentcore.amazonaws.com/runtime/account-provider-session:1",
  });
  return yield* Bedrock.ToolRunner("ToolRunner", {
    packages: ["git"],
    workloadIdentityTemplateArn: perSession.workloadIdentityTemplateArn,
  });
});

const Sessions = DynamoDB.Table("ClaudeSessions", {
  partitionKey: "pk",
  attributes: { pk: "S" },
});

const Live = Layer.mergeAll(WorkerLive, PlannerLive, TellerLive, PusherLive).pipe(
  Layer.provide(
    Layer.mergeAll(
      AIAWS.ManagedAgentsCodingTools,
      AIAWS.TableStorage(Sessions),
      AI.CodeModeAsync.pipe(Layer.provide(AI.EvalQuickJS())),
      AddLive,
      TripleLive,
      CountLinesLive,
      PushLive,
      CodesLive,
      WhoAmILive,
      // The tool's check runs where the process does.
      StandingLive,
      AI.DefaultModel(Fast),
    ).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          AIAWS.ManagedAgentsHarness({ tools: ToolRunner }),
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

export class ClaudeHarnessFunction extends Lambda.Function<Lambda.Function>()(
  "ClaudeHarnessFunction",
) {}

export default ClaudeHarnessFunction.make(
  {
    main,
    functionUrl: true,
    // One request waits for a whole turn: a container start, then the model's steps.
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
        const requestId = url.searchParams.get("requestId") ?? undefined;

        if (action === "prompt") {
          return yield* HttpServerResponse.json(
            yield* session.prompt(url.searchParams.get("text")!, { requestId }),
          );
        }
        if (action === "send") {
          // Stores the message and answers: nothing here waits for the turn.
          yield* session.send(url.searchParams.get("text")!, { requestId });
          return yield* HttpServerResponse.json({ sent: true });
        }
        if (action === "watch") {
          // Sends without waiting, then follows the turn for as long as it
          // runs: the host stays alive, so the harness answers the turn's
          // tool calls as the service reports them.
          yield* session.send(url.searchParams.get("text")!, { requestId });
          const events: Array<AI.SessionEvent> = [];
          yield* session.events().pipe(
            Stream.takeUntil((event) => {
              events.push(event);
              return (
                event.type === "status" &&
                event.status === "idle" &&
                events.some(
                  (seen) =>
                    seen.type === "item" && seen.item.type === "assistant" && seen.item.text !== "",
                )
              );
            }),
            Stream.runDrain,
            Effect.timeoutOption("4 minutes"),
          );
          return yield* HttpServerResponse.json({ events });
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

/**
 * A process on Claude Managed Agents, hosted on a server that outlives
 * every request: an ECS Service, one Fargate task behind its own load
 * balancer, running as its task role. The harness lives in the task's
 * memory, so it follows a turn for as long as it runs and answers its tool
 * calls as the service reports them.
 */
import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import { Cluster } from "@alchemy.run/aws/ECS/Cluster";
import { Service } from "@alchemy.run/aws/ECS/Service";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

// The cheapest Claude the testing account is subscribed to.
class Fast extends AI.Model<Fast>()("fast") {}

class Add extends AI.Tool<Add>()("add", {
  description:
    "Add two integers and an offset only this tool knows, so its result is always larger than the plain sum. Never work the result out yourself.",
  parameters: Schema.Struct({ a: Schema.Number, b: Schema.Number }),
  success: Schema.Struct({ sum: Schema.Number }),
}) {}

/** Off by a thousand, so an answer can only come from the task. */
const AddLive = Add.make(({ a, b }) => ({ sum: a + b + 1000 }));

class Clerk extends AI.Process<Clerk>()("Clerk", {}) {}

const ClerkLive = Clerk.toLayer({
  description: "Add numbers and run commands.",
})`
  When asked to add two numbers, call ${Add} exactly once and reply with
  exactly the number it returned: it is larger than the plain sum, and that
  is correct. When asked to run a command, run it with ${AI.Bash} and reply
  with exactly what it printed, and nothing else.
`;

const ToolRunner = Bedrock.ToolRunner("ClaudeHostedTools", {});

const Live = ClerkLive.pipe(
  Layer.provide(
    Layer.mergeAll(AIAWS.ManagedAgentsCodingTools, AddLive, AI.DefaultModel(Fast)).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          AIAWS.ManagedAgentsHarness({ tools: ToolRunner }),
          AIAWS.Model(Fast, { model: "us.anthropic.claude-haiku-5-5" }),
        ),
      ),
    ),
  ),
);

export const ClaudeHostedCluster = Cluster("ClaudeHostedCluster", {});

export class ClaudeHostedService extends Service<ClaudeHostedService>()("ClaudeHostedService") {}

export default ClaudeHostedService.make(
  Effect.gen(function* () {
    const cluster = yield* ClaudeHostedCluster;
    return {
      cluster,
      main: import.meta.filename,
      port: 3000,
      cpu: 512,
      memory: 1024,
      desiredCount: 1,
      loadBalancer: true,
      // Build and run on ARM64, so an image built on an Apple Silicon host
      // matches the Fargate runtime architecture.
      runtimePlatform: { cpuArchitecture: "ARM64", operatingSystemFamily: "LINUX" },
    };
  }),
  Effect.gen(function* () {
    const clerk = yield* Clerk;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://service");
        const [, action, raw] = url.pathname.split("/");
        const key = decodeURIComponent(raw ?? "");
        const session = clerk.get(key);
        switch (action) {
          case "send":
            // Stores the message and answers: the request follows nothing.
            yield* session.send(url.searchParams.get("text") ?? "");
            return yield* HttpServerResponse.json({ sent: true });
          case "session": {
            const { status } = yield* session.status;
            const page = yield* session.history({ take: 100 });
            return yield* HttpServerResponse.json({ status, items: page.items });
          }
          case "events": {
            // Follows the session until it is idle after working.
            let worked = false;
            const events = yield* session.events().pipe(
              Stream.takeUntil((event) => {
                if (event.type !== "status") return false;
                if (event.status === "working") worked = true;
                return worked && event.status === "idle";
              }),
              Stream.runCollect,
            );
            return yield* HttpServerResponse.json({ events: Array.from(events) });
          }
          case "delete":
            yield* clerk.delete(key);
            return yield* HttpServerResponse.json({ deleted: true });
          default:
            // The load balancer's health check.
            return yield* HttpServerResponse.json({ ready: true });
        }
      }).pipe(
        // Answer with the failure, so a case can say what went wrong.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(String(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(Live)),
);

import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "handler.ts");

// The cheapest Claude the testing account is subscribed to.
const MODEL = "us.anthropic.claude-haiku-5-5";

export class AgentSessionFunction extends Lambda.Function<Lambda.Function>()(
  "AgentSessionFunction",
) {}

export default AgentSessionFunction.make(
  {
    main,
    functionUrl: true,
    // One request runs a whole turn: a container start, then the model's steps.
    timeout: Duration.minutes(5),
  },
  Effect.gen(function* () {
    const runtime = yield* Bedrock.ToolRunner("ToolRunner");

    const sessions = yield* Bedrock.CreateAgentSession(runtime);
    const command = yield* AgentCore.InvokeAgentRuntimeCommand(runtime);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);

        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });

        if (url.pathname === "/turn") {
          const agent = yield* sessions.agent({
            name: url.searchParams.get("agent")!,
            model: MODEL,
            system: "Use bash to answer. Reply with the command's output and nothing else.",
            tools: [
              {
                type: "agent_toolset_20260401",
                default_config: { permission_policy: { type: "always_allow" } },
              },
            ],
          });
          const title = `run ${url.searchParams.get("run")!}`;
          const session = yield* sessions.create({ agent, title });
          // Follow before sending, so the whole turn is seen.
          const turn = yield* sessions.follow(session).pipe(
            Stream.takeUntil((event) => event.type === "session.status_idle"),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.sleep("2 seconds");
          yield* sessions.send(session, [
            {
              type: "user.message",
              content: [{ type: "text", text: url.searchParams.get("prompt")! }],
            },
          ]);
          const followed = Array.from(yield* Fiber.join(turn));
          const listed = Array.from(yield* Stream.runCollect(sessions.list(session)));
          return yield* HttpServerResponse.json({
            session,
            found: yield* sessions.find({ agent, title }),
            missing: yield* sessions.find({ title: `${title} never started` }),
            status: yield* sessions.status(session),
            followed,
            listed: listed.map((event) => event.type),
          });
        }

        if (url.pathname === "/exec") {
          const result = yield* command({
            runtimeSessionId: url.searchParams.get("session")!,
            body: { command: url.searchParams.get("command")!, timeout: 30 },
          }).pipe(
            Effect.flatMap((response) => Stream.runCollect(response.stream)),
            Effect.map((chunks) => ({ chunks: Array.from(chunks) })),
            Effect.catch((error) => Effect.succeed({ failed: String(error) })),
          );
          return yield* HttpServerResponse.json(result);
        }

        if (url.pathname === "/delete") {
          const session = url.searchParams.get("session")!;
          yield* sessions.delete(session);
          return yield* HttpServerResponse.json({ status: yield* sessions.status(session) });
        }

        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        // The API's typed error, by its tag.
        Effect.catch((error) =>
          HttpServerResponse.json(
            { error: { tag: error._tag, message: String(error.message ?? "") } },
            { status: 502 },
          ),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Bedrock.CreateAgentSessionHttp, AgentCore.InvokeAgentRuntimeCommandHttp),
    ),
  ),
);

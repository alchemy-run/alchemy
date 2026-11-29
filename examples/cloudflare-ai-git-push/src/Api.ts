import * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as OpenCode from "@alchemy.run/opencode";
import * as OpenCodeCloudflare from "@alchemy.run/opencode/Cloudflare";
import * as Gateway from "alchemy/Gateway";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Engineer } from "./Engineer.process.ts";
import { Fast, FastLive } from "./Models.ts";
import { Sandbox } from "./Sandbox.ts";

/**
 * The gateway that holds the GitHub token. Only `GitHub.PushRepository`
 * runs there: the model and the sandboxes keep their bindings on the Worker.
 */
const GatewayLive = Gateway.only(GitHub.PushRepository).pipe(
  Layer.provide(Cloudflare.Workers.SandboxGateway),
);

const EngineerLive = Layer.mergeAll(
  OpenCode.HarnessLive,
  OpenCode.CodingTools,
  AI.DefaultModel(Fast),
).pipe(
  Layer.provideMerge(Layer.mergeAll(FastLive, Sandbox, OpenCodeCloudflare.DurableObjectStorage)),
  Layer.provideMerge(GitHub.PushRepositoryHttp),
  Layer.provide(GatewayLive),
);

/** Hosts the Engineer's sessions: OpenCode, and the sandbox each session works in. */
export class Engineers extends Cloudflare.DurableObject<Engineers>()(
  "Engineers",
  Effect.gen(function* () {
    const engineer = yield* Engineer;

    return Effect.succeed({
      /** Give a session a task and return once it is stored. */
      send: (key: string, text: string) =>
        engineer.get(key).send(text, { requestId: "task" }).pipe(Effect.orDie),
      /** What the session has done so far. */
      history: (key: string) => engineer.get(key).history({ take: 200 }).pipe(Effect.orDie),
    });
  }).pipe(Effect.provide(EngineerLive)),
) {}

/**
 * `POST /tasks/<name>` with the task as its body starts a session.
 * `GET /tasks/<name>` shows what it did.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const engineers = yield* Engineers;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, area, name] = new URL(request.url, "http://api").pathname.split("/");
        if (area !== "tasks" || name === undefined) {
          return HttpServerResponse.text("not found", { status: 404 });
        }
        const sessions = engineers.getByName("main");
        if (request.method === "POST") {
          yield* sessions.send(name, yield* request.text);
          return HttpServerResponse.text("started", { status: 202 });
        }
        return yield* HttpServerResponse.json(yield* sessions.history(name));
      }).pipe(Effect.orDie),
    };
  }),
) {}

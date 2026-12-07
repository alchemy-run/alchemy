import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as OpenCode from "@alchemy.run/opencode";
import * as OpenCodeCloudflare from "@alchemy.run/opencode/Cloudflare";
import * as Gateway from "alchemy/Gateway";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Engineer, EngineerLive } from "./Engineer.process.ts";
import { Fast, FastLive } from "./Models.ts";
import { Sandbox } from "./Sandbox.ts";

/** What a session runs on: OpenCode, its model, and the sandbox its commands run in. */
const Harness = Layer.mergeAll(
  OpenCode.HarnessLive,
  OpenCode.CodingTools,
  AI.DefaultModel(Fast),
).pipe(
  // Merged, because the Engineer's prose needs the sandboxes too: it mentions a binding.
  Layer.provideMerge(Layer.mergeAll(FastLive, Sandbox, OpenCodeCloudflare.DurableObjectStorage)),
);

/** A Durable Object for each session of the Engineer. */
const EngineerSessions = AICloudflare.DurableObjectSessions(
  EngineerLive.pipe(Layer.provide(Harness)),
);

/**
 * The gateway that holds the GitHub token. Only `GitHub.PushRepository`
 * runs there: the model and the sandboxes keep their bindings on the Worker.
 */
const GatewayLive = Gateway.only(GitHub.PushRepository).pipe(
  Layer.provide(Cloudflare.Workers.SandboxGateway),
);

const Live = EngineerSessions.pipe(
  Layer.provide(GitHub.PushRepositoryHttp),
  Layer.provide(GatewayLive),
);

/**
 * `POST /tasks/<name>` with the task as its body starts a session.
 * `GET /tasks/<name>` shows what it did.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const engineer = yield* Engineer;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, area, name] = new URL(request.url, "http://api").pathname.split("/");
        if (area !== "tasks" || name === undefined) {
          return HttpServerResponse.text("not found", { status: 404 });
        }
        const session = engineer.get(name);
        if (request.method === "POST") {
          // Returns once the task is stored: the session works on in its own object.
          yield* session.send(yield* request.text, { requestId: "task" });
          return HttpServerResponse.text("started", { status: 202 });
        }
        return yield* HttpServerResponse.json(yield* session.history({ take: 200 }));
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Live)),
) {}

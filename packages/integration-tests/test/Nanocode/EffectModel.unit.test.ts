import * as AI from "@alchemy.run/ai";
import { WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import { Contracts } from "@alchemy.run/nanocode";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import { makeToolService } from "@alchemy.run/nanocode/Cloudflare/ToolWorker";
import { describe, expect, test } from "@alchemy.run/test";
import * as RequestContext from "alchemy/RequestContext";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Request from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Vision, vision, draw } from "./fixtures/Vision.ts";

class Owner extends RequestContext.make<Owner>()("Notes/Owner", Schema.String) {}
class Notes extends AI.Process<Notes>()("Notes", { as: [Owner] }) {}
class Gpt extends AI.Model<Gpt>()("gpt-5") {}
const options = { main: import.meta.url, token: Redacted.make("test") };
const actor = { [Owner.key]: "ada" };
const namespace = {
  idFromName: (name: string) => name,
  get: () => ({ alchemyActor: async () => actor }),
};
const dispatch = (
  path: string,
  body?: string,
  endpoint = "https://api.anthropic.com/v1/messages",
) =>
  Request.fromWeb(
    new globalThis.Request("https://tools/" + path, {
      method: body === undefined ? "GET" : "POST",
      body,
      headers: {
        "x-nanocode-model": JSON.stringify({
          endpoint,
          authority: { account_id: "account", session_name: "Notes/one", session_id: "one" },
        }),
      },
    }),
  );

describe("Split model forwarding", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect(
    "streams an OpenAI-named Effect model through its round middleware as the session owner",
    () =>
      Effect.gen(function* () {
        const original = yield* Vision;
        let rounds = 0;
        const live = Layer.succeed(Gpt, {
          ...original,
          round: (as) => (effect) => {
            expect(as).toEqual(actor);
            rounds++;
            return original.round(as)(effect);
          },
        });
        const { declaration } = AgentSessions(
          "NotesAgent",
          Notes.toLayer({ description: "Notes" })`Take notes.`,
          { ...options, provider: "effect", model: Gpt },
          live,
        );
        const service = yield* makeToolService([], { declaration }, live).pipe(
          Effect.provideService(WorkerEnvironment, { [declaration!.binding]: namespace }),
        );
        const send = (path: string, body?: string) =>
          service.fetch.pipe(
            Effect.provideService(Request.HttpServerRequest, dispatch(path, body)),
            Effect.map((response) => Response.toWeb(response)),
          );
        const catalog = yield* send("declaration");
        const { limits } = (yield* Effect.promise(() => catalog.json())) as {
          limits: Record<string, unknown>;
        };
        const [model] = Object.keys(limits);
        expect(Contracts.wireProvider("claude", model)).toBe("claude");
        const response = yield* send(
          "model",
          JSON.stringify({ model, messages: [{ role: "user", content: "hello" }] }),
        );
        expect(response.status).toBe(200);
        const body = yield* Effect.promise(() => response.text());
        expect(body).toContain('"model":"' + model + '"');
        expect(body).toContain("event: message_stop");
        expect((yield* send("model", "{")).status).toBe(400);
        expect(
          (yield* send("model", JSON.stringify({ model: "other", messages: [] }))).status,
        ).toBe(400);
        expect((yield* send("warm")).status).toBe(204);
        expect((yield* send("socket")).status).toBe(426);
        expect(rounds).toBe(1);
      }).pipe(Effect.provide([vision(draw), RuntimeContext.phantom])),
  );

  test.effect("selects Gemini by endpoint for requests without a model field", () =>
    Effect.gen(function* () {
      class Flash extends AI.Model<Flash>()("gemini-flash") {}
      class Pro extends AI.Model<Pro>()("gemini-pro") {}
      const { declaration } = AgentSessions(
        "NotesAgent",
        Notes.toLayer({ description: "Notes" })`Take notes with ${Pro}.`,
        { ...options, provider: "antigravity", model: Flash },
        Layer.empty,
      );
      const service = yield* makeToolService([], { declaration }, Layer.empty).pipe(
        Effect.provideService(WorkerEnvironment, {
          [declaration!.binding]: namespace,
          MODEL_EGRESS: { fetch: async () => new globalThis.Response(null, { status: 204 }) },
        }),
      );
      const send = (model: string) =>
        service.fetch.pipe(
          Effect.provideService(
            Request.HttpServerRequest,
            dispatch(
              "model",
              "{}",
              "https://generativelanguage.googleapis.com/v1beta/models/" +
                model +
                ":streamGenerateContent",
            ),
          ),
        );
      expect((yield* send(Pro.modelName)).status).toBe(204);
      expect((yield* send("unknown")).status).toBe(403);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );
});

// src/Api.ts
import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Notes, Sandbox, Writer } from "./Agent.ts";

const Bindings = Layer.mergeAll(Anthropic.CreateSessionHttp, Anthropic.ReadWriteMemoryStoreHttp);

/**
 * - `POST /sessions` starts a session with the request body as its task
 * - `GET /sessions/:id` reads the session's status and the agent's replies
 * - `DELETE /sessions/:id` deletes the session
 * - `PUT /notes/:name` writes a note the agent reads in every session
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Every session has the notes mounted in its container, to read.
    const writer = yield* Writer;
    const sessions = yield* Anthropic.CreateSession(writer, Sandbox, {
      memoryStores: [{ store: Notes, access: "read_only" }],
    });
    const notes = yield* Anthropic.ReadWriteMemoryStore(Notes);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");
        const [, collection, id = ""] = url.pathname.split("/");

        if (collection === "notes" && request.method === "PUT") {
          const body = yield* request.text;
          const note = yield* notes.put(`/${id}.md`, body);
          return yield* HttpServerResponse.json({ path: note.path });
        }
        if (collection !== "sessions") return HttpServerResponse.text("ok");

        if (request.method === "POST") {
          const task = yield* request.text;
          const session = yield* sessions.create({
            title: "Release notes",
            // A quarter of list-price usage is far more than one answer costs.
            budget: { type: "limit", max_list_cost: { currency: "USD", amount: "25" } },
            initial_events: [{ type: "user.message", content: [{ type: "text", text: task }] }],
          });
          return yield* HttpServerResponse.json({ sessionId: session.id }, { status: 201 });
        }
        if (request.method === "DELETE") {
          yield* sessions.delete(id);
          return yield* HttpServerResponse.json({ deleted: true });
        }
        const session = yield* sessions.get(id);
        if (session === undefined) return HttpServerResponse.text("not found", { status: 404 });
        const events = yield* sessions.events(id).pipe(Stream.runCollect);
        return yield* HttpServerResponse.json({
          status: session.status,
          replies: Anthropic.agentText(events),
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Bindings)),
) {}

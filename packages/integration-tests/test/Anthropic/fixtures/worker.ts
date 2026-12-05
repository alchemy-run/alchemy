import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { BindingAgent, BindingEnvironment, BindingMemory } from "./resources.ts";

const BindingsLive = Layer.mergeAll(
  Anthropic.CreateMessageHttp,
  Anthropic.CreateSessionHttp,
  Anthropic.ReadMemoryStoreHttp,
  Anthropic.WriteMemoryStoreHttp,
  Anthropic.ReadWriteMemoryStoreHttp,
);

export default class AnthropicWorker extends Cloudflare.Worker<AnthropicWorker>()(
  "AnthropicWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const createMessage = yield* Anthropic.CreateMessage();
    const sessions = yield* Anthropic.CreateSession(BindingAgent, BindingEnvironment);
    const reader = yield* Anthropic.ReadMemoryStore(BindingMemory);
    const writer = yield* Anthropic.WriteMemoryStore(BindingMemory);
    const memory = yield* Anthropic.ReadWriteMemoryStore(BindingMemory);

    const routes: Record<string, (url: URL) => Effect.Effect<unknown, unknown, RuntimeContext>> = {
      "/message": () =>
        Effect.gen(function* () {
          const message = yield* createMessage({
            model: "claude-haiku-4-5",
            max_tokens: 16,
            system: "Reply with exactly the word the user asks for, and nothing else.",
            messages: [{ role: "user", content: "Say pong." }],
          });
          return {
            role: message.role,
            stopReason: message.stop_reason,
            text: message.content.flatMap((block) =>
              "text" in block && typeof block.text === "string" ? [block.text] : [],
            ),
          };
        }),
      "/session/create": (url) =>
        Effect.gen(function* () {
          const session = yield* sessions.create({
            title: url.searchParams.get("title") ?? "bindings",
            metadata: { purpose: "bindings-test" },
            // A cent of list-price usage is more than one short reply costs.
            budget: { type: "limit", max_list_cost: { currency: "USD", amount: "25" } },
          });
          return {
            sessionId: session.id,
            agentId: session.agent.id,
            environmentId: session.environment_id,
            metadata: session.metadata,
          };
        }),
      "/session/send": (url) =>
        sessions
          .send(url.searchParams.get("id") ?? "", [
            { type: "user.message", content: [{ type: "text", text: "Say pong." }] },
          ])
          .pipe(Effect.as({ sent: true })),
      "/session/events": (url) =>
        Effect.gen(function* () {
          const id = url.searchParams.get("id") ?? "";
          const session = yield* sessions.get(id);
          const events = yield* sessions.events(id).pipe(Stream.runCollect);
          return {
            status: session?.status,
            types: Array.from(events).map((event) => event.type),
            replies: Array.from(events).flatMap((event) =>
              event.type === "agent.message"
                ? [JSON.stringify((event as { content?: unknown }).content)]
                : [],
            ),
          };
        }),
      "/session/list": () =>
        sessions.list().pipe(
          Stream.runCollect,
          Effect.map((all) => ({ ids: Array.from(all).map((session) => session.id) })),
        ),
      "/session/delete": (url) =>
        Effect.gen(function* () {
          const id = url.searchParams.get("id") ?? "";
          yield* sessions.archive(id);
          const archived = yield* sessions.get(id);
          yield* sessions.delete(id);
          // Deleting one that is gone succeeds.
          yield* sessions.delete(id);
          const gone = yield* sessions.get(id);
          return { archivedAt: archived?.archived_at ?? null, gone: gone === undefined };
        }),
      "/memory": (url) =>
        Effect.gen(function* () {
          const dir = `/${url.searchParams.get("run") ?? "run"}/`;
          const missing = yield* reader.get(`${dir}a.md`);
          const created = yield* writer.put(`${dir}a.md`, "first");
          const replaced = yield* writer.put(`${dir}a.md`, "second");
          yield* memory.put(`${dir}b.md`, "other");
          const read = yield* reader.get(`${dir}a.md`);
          const listed = yield* memory.list(dir).pipe(Stream.runCollect);
          yield* writer.delete(`${dir}a.md`);
          yield* memory.delete(`${dir}b.md`);
          // Deleting one that is gone succeeds.
          yield* writer.delete(`${dir}a.md`);
          const after = yield* memory.list(dir).pipe(Stream.runCollect);
          return {
            missing: missing === undefined,
            sameMemory: created.memoryId === replaced.memoryId,
            read: read?.content,
            listed: Array.from(listed)
              .map((document) => document.path)
              .sort(),
            after: Array.from(after).length,
          };
        }),
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const route = routes[url.pathname];
        if (route === undefined) return HttpServerResponse.text("ok");
        return yield* route(url).pipe(
          Effect.flatMap((body) => HttpServerResponse.json(body)),
          Effect.catchCause((cause) =>
            HttpServerResponse.json({ detail: String(cause) }, { status: 500 }),
          ),
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(BindingsLive)),
) {}

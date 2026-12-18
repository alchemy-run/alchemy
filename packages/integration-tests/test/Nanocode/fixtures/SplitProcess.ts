import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { Agent } from "@alchemy.run/nanocode/Cloudflare/Agent";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
import { Models } from "@alchemy.run/nanocode/Models";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

export const token = Redacted.make(globalThis.__ALCHEMY_RUNTIME__ ? "" : crypto.randomUUID());

class Notes extends AI.Process<Notes>()("SplitNotes", {}) {}

class Chat extends AI.Process<Chat>()("Chat", {}) {}
export const assistant = Agent("Assistant", {
  token,
  model: Models.claude["claude-haiku-5-5"],
  thinking: "low",
  egress: { type: "service", worker: Worker.ref("Model") },
});
const ChatLive = assistant.sessions(Chat, { turn: { claude_orchestration: "direct" } });

const Sessions = SplitSessions(Notes, {
  runner: Worker.ref("Agent"),
  provider: "claude",
  model: "claude-haiku-5-5",
  instructions: "Answer in one sentence.",
  token: Config.Redacted("SPLIT_PROCESS_TOKEN"),
  turn: { claude_orchestration: "direct" },
  timeout: "30 seconds",
});

export default class SplitProcess extends Worker<SplitProcess>()(
  "SplitProcess",
  { main: import.meta.url, env: { SPLIT_PROCESS_TOKEN: token } },
  Effect.gen(function* () {
    const notes = yield* Notes;
    const chat = yield* Chat;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const path = new URL(request.url, "http://client").pathname;
        if (path === "/socket" || path === "/watch")
          return yield* chat.get("socket").serve(request, {
            allow: path === "/socket" ? ["send"] : [],
            origins: ["https://example.com"],
          });
        if (path === "/control") {
          const session = notes.get("control");
          const stream = yield* session.events().pipe(
            Stream.takeUntil((event) => event.type === "live" && event.text === "split-ok"),
            Stream.runCollect,
            Effect.timeout("12 seconds"),
            Effect.forkChild,
          );
          yield* Effect.sleep("350 millis");
          const reply = yield* session
            .prompt("hold-for-interrupt", { requestId: "stop-me" })
            .pipe(Effect.result, Effect.forkChild);
          const events = yield* Fiber.join(stream);
          const item = events.find((event) => event.type === "item");
          const state = yield* session.status.pipe(
            Effect.repeat({
              until: (status) => status.status === "working" && status.queued.length === 0,
              schedule: Schedule.spaced("150 millis"),
              times: 8,
            }),
          );
          yield* session.interrupt;
          const outcome = yield* Fiber.join(reply);
          return yield* HttpServerResponse.json({ item, state, outcome: outcome._tag });
        }
        const session = notes.get("process");
        const reply = yield* session.prompt("Hello", { requestId: "process-first" });
        yield* session.steer("Again", { requestId: "process-next" });
        const { items } = yield* session.history().pipe(
          Effect.repeat({
            until: (page) => page.items.length >= 4,
            schedule: Schedule.spaced("500 millis"),
            times: 8,
          }),
        );
        return yield* HttpServerResponse.json({ text: reply.text, items });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide([Sessions, ChatLive])),
) {}

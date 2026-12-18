import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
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
    return {
      fetch: Effect.gen(function* () {
        if ((yield* HttpServerRequest).url.endsWith("/control")) {
          const session = notes.get("control");
          const stream = yield* session.events().pipe(
            Stream.filter((event) => event.type === "item"),
            Stream.runHead,
            Effect.timeout("12 seconds"),
            Effect.forkChild,
          );
          yield* Effect.sleep("350 millis");
          const reply = yield* session
            .prompt("hold-for-interrupt", { requestId: "stop-me" })
            .pipe(Effect.result, Effect.forkChild);
          const item = yield* Fiber.join(stream);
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
  }).pipe(Effect.provide(Sessions)),
) {}

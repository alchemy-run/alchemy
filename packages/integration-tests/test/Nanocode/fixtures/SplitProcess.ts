import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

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
  { main: import.meta.url, env: { SPLIT_PROCESS_TOKEN: Config.Redacted("SPLIT_PROCESS_TOKEN") } },
  Effect.gen(function* () {
    const notes = yield* Notes;
    return {
      fetch: Effect.gen(function* () {
        const session = notes.get("process");
        const reply = yield* session.prompt("Hello", { requestId: "process-first" });
        const { items } = yield* session.history();
        return yield* HttpServerResponse.json({ text: reply.text, items });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Sessions)),
) {}

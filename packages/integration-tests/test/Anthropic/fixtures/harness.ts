/**
 * A process on Claude Managed Agents, each session in a Durable Object.
 * Its prose mentions a tool of its own, which the session's object runs,
 * and `AI.Bash`, which Anthropic runs in the session's container.
 *
 * - `GET /prompt/:key?text=` sends a message and waits for the answer
 * - `GET /send/:key?text=&id=` sends a message without waiting
 * - `GET /state/:key` reads where the session stands and its transcript
 * - `GET /delete/:key` deletes the session
 */
import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as AnthropicAI from "@alchemy.run/anthropic/AI";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

class Fast extends AI.Model<Fast>()("fast") {}

const FastLive = AnthropicAI.Model(Fast, { model: "claude-haiku-4-5" });

/** Answered by the session's object: the model cannot know what it returns. */
export class Passphrase extends AI.Tool<Passphrase>()("passphrase", {
  description: "Look up the passphrase that opens a door.",
  parameters: Schema.Struct({ door: Schema.String }),
  success: Schema.Struct({ passphrase: Schema.String }),
}) {}

const PassphraseLive = Passphrase.make(
  Effect.fn(function* ({ door }) {
    const call = yield* AI.ToolCall;
    // The call names the Managed Agents session it came from.
    return { passphrase: `${door.length}-heliotrope-${call.conversationId}` };
  }),
);

export class Keeper extends AI.Process<Keeper>()("Keeper", {}) {}

const KeeperLive = Keeper.toLayer({ description: "Keeps the passphrases." })`
  When asked for a door's passphrase, call ${Passphrase} and reply with the passphrase alone.
  When asked to run a command, run it with ${AI.Bash} and reply with what it printed, alone.
`;

const Sessions = AICloudflare.DurableObjectSessions(
  KeeperLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        AnthropicAI.HarnessLive,
        AnthropicAI.Bash,
        PassphraseLive,
        AI.DefaultModel(Fast).pipe(Layer.provideMerge(FastLive)),
      ),
    ),
  ),
);

export default class HarnessWorker extends Cloudflare.Worker<HarnessWorker>()(
  "HarnessWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const keeper = yield* Keeper;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://harness");
        const [, action, key = ""] = url.pathname.split("/");
        const session = keeper.get(key);
        const text = url.searchParams.get("text") ?? "";
        switch (action) {
          case "ready":
            return yield* HttpServerResponse.json({ ready: true });
          case "prompt":
            return yield* HttpServerResponse.json(yield* session.prompt(text));
          case "send":
            yield* session.send(text, { requestId: url.searchParams.get("id") ?? "first" });
            return yield* HttpServerResponse.json({ sent: true });
          case "state":
            return yield* HttpServerResponse.json({
              state: yield* session.status,
              items: (yield* session.history({ take: 100 })).items,
            });
          case "delete":
            yield* keeper.delete(key);
            return yield* HttpServerResponse.json({ deleted: true });
          default:
            return HttpServerResponse.text("not found", { status: 404 });
        }
      }).pipe(
        // Answer with the failure, so a case can say what went wrong.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(Sessions)),
) {}

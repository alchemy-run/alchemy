/**
 * A process on Claude Managed Agents, each session in a Durable Object.
 * Its prose mentions a tool of its own, which the session's object runs,
 * and `AI.Bash`, which Anthropic runs in the session's container. A second
 * process, `Clerk`, mentions an MCP server: the session's object connects
 * to it and calls its tools. `?process=clerk` picks it.
 *
 * - `GET /prompt/:key?text=` sends a message and waits for the answer
 * - `GET /send/:key?text=&id=` sends a message without waiting
 * - `GET /state/:key` reads where the session stands and its transcript
 * - `GET /delete/:key` deletes the session
 */
import * as AI from "@alchemy.run/ai";
import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { McpClient, McpProtocol } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import HarnessMcpWorker from "./mcp-worker.ts";

class Fast extends AI.Model<Fast>()("fast") {}

const FastLive = AIAnthropic.ManagedAgentsModel(Fast, { model: "claude-haiku-4-5" });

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

/** An MCP server on another Worker, whose tools only it can answer. */
export class Codes extends AI.McpServer<Codes>()("codes") {}

/** Reached through a service binding, in place of the server's public URL. */
const CodesLive = Layer.unwrap(
  Effect.map(Cloudflare.Workers.Fetch(HarnessMcpWorker), (fetch) =>
    Codes.layer(
      McpClient.layerHttp({
        name: "anthropic-harness-test",
        version: "1.0.0",
        protocol: McpProtocol.v2026_07_28,
        url: "https://codes/mcp",
      }).pipe(
        Layer.provide(
          Layer.effect(
            HttpClient.HttpClient,
            Effect.map(Effect.context<RuntimeContext>(), (context) =>
              HttpClient.make((request) =>
                fetch(request).pipe(
                  Effect.mapError(
                    (cause) =>
                      new HttpClientError.HttpClientError({
                        reason: new HttpClientError.TransportError({ request, cause }),
                      }),
                  ),
                  Effect.provideContext(context),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  ),
);

export class Clerk extends AI.Process<Clerk>()("Clerk", {}) {}

const ClerkLive = Clerk.toLayer({ description: "Looks up secret codes." })`
  When asked for a word's code, look it up with ${Codes} and reply with the code alone.
`;

const Sessions = AICloudflare.DurableObjectSessions(
  Layer.mergeAll(KeeperLive, ClerkLive).pipe(
    Layer.provide(
      Layer.mergeAll(
        AIAnthropic.ManagedAgentsHarness(),
        AICloudflare.DurableObjectStorage,
        AIAnthropic.ManagedAgentsCodingTools,
        PassphraseLive,
        CodesLive,
        AI.DefaultModel(Fast).pipe(Layer.provideMerge(FastLive)),
      ),
    ),
    Layer.provideMerge(Cloudflare.Workers.FetchBinding),
  ),
);

export default class HarnessWorker extends Cloudflare.Worker<HarnessWorker>()(
  "HarnessWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const keeper = yield* Keeper;
    const clerk = yield* Clerk;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://harness");
        const [, action, key = ""] = url.pathname.split("/");
        const process = url.searchParams.get("process") === "clerk" ? clerk : keeper;
        const session = process.get(key);
        const text = url.searchParams.get("text") ?? "";
        switch (action) {
          case "ready":
            return yield* HttpServerResponse.json({ ready: true });
          case "prompt": {
            const reply = yield* session.prompt(text);
            return yield* HttpServerResponse.json(reply);
          }
          case "send":
            yield* session.send(text, { requestId: url.searchParams.get("id") ?? "first" });
            return yield* HttpServerResponse.json({ sent: true });
          case "state":
            return yield* HttpServerResponse.json({
              state: yield* session.status,
              items: (yield* session.history({ take: 100 })).items,
            });
          case "delete":
            yield* process.delete(key);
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

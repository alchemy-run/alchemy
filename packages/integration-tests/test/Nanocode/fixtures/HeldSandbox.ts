import * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

export const token = Redacted.make(globalThis.__ALCHEMY_RUNTIME__ ? "" : crypto.randomUUID());

/**
 * What happened to the sandboxes, in order. A test creates its table and writes `release`.
 * After `hold`, the first removal takes until `finish`.
 */
export const Ledger = Cloudflare.D1.Database("SandboxLedger");

class HeldModel extends AI.Model<HeldModel>()("held") {}
class Held extends AI.Process<Held>()("Held", {}) {}

const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});
/** Runs one command, then answers. */
const HeldModelLive = HeldModel.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.die("Expected a streamed turn"),
      streamText: ({ prompt }) =>
        prompt.content.some((message) => message.role === "tool")
          ? Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "text-start", id: "reply" },
              { type: "text-delta", id: "reply", delta: "done" },
              { type: "text-end", id: "reply" },
              { type: "finish", reason: "stop", usage },
            )
          : Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "tool-call", id: "toolu_held", name: "bash", params: { command: "true" } },
              { type: "finish", reason: "tool-calls", usage },
            ),
    }),
  ),
);

/** A sandbox platform whose `open` finds no sandbox, then takes until `release` to create one. */
const HeldSandboxes = Layer.effect(
  AI.Sandboxes,
  Effect.gen(function* () {
    const db = yield* Cloudflare.D1.QueryDatabase(Ledger);
    const log = (event: string) =>
      db.prepare("INSERT INTO events (event) VALUES (?)").bind(event).run();
    const count = (event: string) =>
      db
        .prepare("SELECT count(*) AS seen FROM events WHERE event = ?")
        .bind(event)
        .first<number>("seen");
    const until = (event: string) =>
      count(event).pipe(
        Effect.repeat({
          until: (seen) => seen === 1,
          schedule: Schedule.spaced("3 seconds"),
          times: 10,
        }),
        Effect.flatMap((seen) =>
          seen === 1 ? Effect.void : Effect.die(`The test never wrote "${event}"`),
        ),
      );
    return {
      open: Effect.fn(function* () {
        yield* log("opening");
        yield* until("release");
        yield* log("created");
        return {
          start: () => Effect.die("unexpected"),
          exec: () => Effect.as(log("command"), { exitCode: 0, stdout: "", stderr: "" }),
        };
      }),
      suspend: () => Effect.void,
      remove: Effect.fn(function* () {
        yield* log("removed");
        if ((yield* count("hold")) === 1 && (yield* count("removed")) === 1) yield* until("finish");
      }),
    };
  }),
).pipe(Layer.provide(Cloudflare.D1.QueryDatabaseBinding));

export default AgentSessions(
  "Held",
  Held.toLayer({ description: "Run a command." })`Run it with ${AI.Bash}.`,
  {
    main: import.meta.url,
    provider: "effect",
    model: HeldModel,
    token,
    deleteSessions: true,
    workersDev: true,
    sandboxes: HeldSandboxes,
  },
  HeldModelLive,
);

import type * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Nanocode from "@alchemy.run/nanocode";
import * as NanocodeCloudflare from "@alchemy.run/nanocode/Cloudflare";
import * as OpenCode from "@alchemy.run/opencode";
import * as OpenCodeCloudflare from "@alchemy.run/opencode/Cloudflare";
import * as Pi from "@alchemy.run/pi";
import * as PiCloudflare from "@alchemy.run/pi/Cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ChatHandlers } from "./chat/Handlers.ts";
import { ChatRpcs } from "./chat/Rpcs.ts";
import {
  Adder,
  Customer,
  Metered,
  Operator,
  ProcessesLive,
  rounds,
  Teller,
  Waiter,
  Writer,
} from "./Processes.ts";

/** What a test asks of a session. */
export interface Ask {
  readonly action: string;
  readonly text?: string;
  readonly requestId?: string;
}

/**
 * A Durable Object's methods over the processes, on whichever harness its
 * Layer provides. One object holds every session of a test run.
 */
const sessions = Effect.gen(function* () {
  const processes: Record<string, AI.ProcessClient<any>> = {
    Adder: yield* Adder,
    Operator: yield* Operator,
    Teller: yield* Teller,
    Waiter: yield* Waiter,
    Writer: yield* Writer,
  };
  const state = yield* Cloudflare.DurableObjectState;

  /**
   * Where `text` is stored in this object: the SQLite tables with a row
   * that holds it, and the keys whose value does. A harness keeps its
   * sessions in the tables, and what is beside them under the keys.
   */
  const holding = Effect.fn(function* (text: string) {
    const held = (value: unknown) =>
      JSON.stringify(value, (_, each) =>
        each instanceof ArrayBuffer ? new TextDecoder().decode(each) : each,
      ).includes(text);
    const tables = yield* (yield* state.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    )).toArray();
    const found: Array<string> = [];
    for (const { name } of tables) {
      // The platform's own tables cannot be read, and hold nothing of a harness.
      if (name.startsWith("_cf_")) continue;
      const rows = yield* (yield* state.storage.sql.exec(`SELECT * FROM "${name}"`)).toArray();
      if (held(rows)) found.push(name);
    }
    for (const [key, value] of yield* state.storage.list()) {
      if (held(value)) found.push(`key:${key}`);
    }
    return { tables: tables.length, found };
  });

  return Effect.succeed({
    ask: Effect.fn(function* (name: string, key: string, ask: Ask) {
      const process = processes[name];
      if (process === undefined) return undefined;
      const session = process.get(key);
      const sent = ask.requestId === undefined ? {} : { requestId: ask.requestId };
      return yield* Match.value(ask.action).pipe(
        // Start the session as the customer named in `text`.
        Match.when("start", () =>
          Effect.as(
            (process.start as AI.ProcessClient<Customer>["start"])(key, {
              as: Customer.context(ask.text ?? ""),
              model: Metered,
            }),
            { ok: true },
          ),
        ),
        // Whom each round on a metered model was counted against, in this instance.
        Match.when("rounds", () => Effect.succeed({ messages: JSON.stringify(rounds) })),
        Match.when("send", () => Effect.as(session.send(ask.text ?? "", sent), { ok: true })),
        Match.when("prompt", () => session.prompt(ask.text ?? "", sent)),
        Match.when("steer", () => Effect.as(session.steer(ask.text ?? "", sent), { ok: true })),
        // Idle with nothing queued: every message it was given has been answered.
        Match.when("wait", () =>
          session.events().pipe(
            Stream.filter(
              (event) =>
                event.type === "status" && event.status === "idle" && event.queued.length === 0,
            ),
            Stream.runHead,
            Effect.as({ ok: true }),
          ),
        ),
        Match.when("interrupt", () => Effect.as(session.interrupt, { ok: true })),
        Match.when("delete", () => Effect.as(process.delete(key), { ok: true })),
        Match.when("stored", () =>
          Effect.map(holding(ask.text ?? ""), (stored) => ({ messages: JSON.stringify(stored) })),
        ),
        Match.when("status", () =>
          Effect.map(Stream.runHead(session.events()), (first) => ({
            messages: JSON.stringify(Option.getOrUndefined(first)),
          })),
        ),
        // Where it stands, with what is in flight and why its newest turn has no answer.
        Match.when("state", () =>
          Effect.map(session.status, (state) => ({ messages: JSON.stringify(state) })),
        ),
        Match.when("messages", () =>
          Effect.map(session.history({ take: 200 }), (page) => ({
            messages: JSON.stringify(page.items),
          })),
        ),
        Match.orElse(() => Effect.succeed(undefined)),
        Effect.orDie,
      );
    }),
  });
});

/** The processes on Pi. */
export class PiAgents extends Cloudflare.DurableObject<PiAgents>()(
  "PiAgents",
  sessions.pipe(
    Effect.provide(
      ProcessesLive.pipe(
        Layer.provide(Pi.HarnessLive),
        Layer.provide(PiCloudflare.DurableObjectStorage),
      ),
    ),
  ),
) {}

/** The same processes on OpenCode: only the harness and its storage differ. */
export class OpenCodeAgents extends Cloudflare.DurableObject<OpenCodeAgents>()(
  "OpenCodeAgents",
  sessions.pipe(
    Effect.provide(
      ProcessesLive.pipe(
        Layer.provide(OpenCode.HarnessLive),
        Layer.provide(OpenCodeCloudflare.DurableObjectStorage),
      ),
    ),
  ),
) {}

/** One object per Adder session, named by its key, serving it as `ChatRpcs`. */
const served = Effect.gen(function* () {
  const adder = yield* Adder;
  const state = yield* Cloudflare.DurableObjectState;
  return Effect.sync(() => ChatHandlers(adder.get(state.id.name ?? "")));
});

/** An Adder session a browser reaches, on Pi. */
export class PiSessions extends Cloudflare.RpcDurableObject<PiSessions>()(
  "PiSessions",
  { schema: ChatRpcs },
  served.pipe(
    Effect.provide(
      ProcessesLive.pipe(
        Layer.provide(Pi.HarnessLive),
        Layer.provide(PiCloudflare.DurableObjectStorage),
      ),
    ),
  ),
) {}

/** The same, on OpenCode. */
export class OpenCodeSessions extends Cloudflare.RpcDurableObject<OpenCodeSessions>()(
  "OpenCodeSessions",
  { schema: ChatRpcs },
  served.pipe(
    Effect.provide(
      ProcessesLive.pipe(
        Layer.provide(OpenCode.HarnessLive),
        Layer.provide(OpenCodeCloudflare.DurableObjectStorage),
      ),
    ),
  ),
) {}

export class NanocodeAgents extends Cloudflare.DurableObject<NanocodeAgents>()(
  "NanocodeAgents",
  sessions.pipe(
    Effect.provide(
      ProcessesLive.pipe(
        Layer.provide(Nanocode.HarnessLive),
        Layer.provide(NanocodeCloudflare.DurableObjectStorage()),
      ),
    ),
  ),
) {}

export class NanocodeSessions extends Cloudflare.RpcDurableObject<NanocodeSessions>()(
  "NanocodeSessions",
  { schema: ChatRpcs },
  served.pipe(
    Effect.provide(
      ProcessesLive.pipe(
        Layer.provide(Nanocode.HarnessLive),
        Layer.provide(NanocodeCloudflare.DurableObjectStorage()),
      ),
    ),
  ),
) {}

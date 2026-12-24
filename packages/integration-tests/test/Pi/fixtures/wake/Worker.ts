/**
 * A Pi harness in a real Durable Object, whose storage can cut the object
 * off where an eviction or a failed alarm write would. Everything beneath
 * the cut is the object's own: Pi's tables, the alarm and its callbacks. The
 * model answers from code and counts its answers in the object's storage, so
 * a case reads them without opening the harness, which would resume it.
 *
 * - `GET /create/:key` creates the conversation
 * - `GET /send/:key?fault=` gives it a message, without waiting for the answer
 * - `GET /schedule/:key` has every answer schedule the other callback itself
 * - `GET /read/:key` reads what is stored, and leaves the harness closed
 * - `GET /tick/:key` schedules another callback on the object's alarm
 * - `GET /crash/:key` ends this copy of the object
 */
import * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Pi from "@alchemy.run/pi";
import * as PiCloudflare from "@alchemy.run/pi/Cloudflare";
import * as Alchemy from "alchemy";
import { type Callback, CallbackError, Callbacks } from "alchemy/Callback";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/**
 * - `evicted`: the object is lost once Pi stored the message, at the next wake it arms
 * - `raced`: as `evicted`, after a wake armed before the message was stored has come and gone
 * - `refused`: no wake can be stored
 * - `unrenewed`: the wake that runs the message cannot store the one after it
 */
export type Fault = "evicted" | "raced" | "refused" | "unrenewed";

export interface Read {
  /** How many answers the model gave. */
  readonly answers: number;
  /** When the object's alarm is due. */
  readonly alarm: number | null;
  /** How many answers there were when the other callback ran. */
  readonly ticked: number | null;
  /** Whether a wake was refused. */
  readonly refused: boolean;
}

class Echo extends AI.Model<Echo>()("echo") {}

const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

export class WakeSession extends Cloudflare.DurableObject<WakeSession>()(
  "WakeSession",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    const storage = state.storage;
    const answers = Effect.map(storage.get<number>("answers"), (count) => count ?? 0);

    let fault: Fault | undefined;
    let pi: { wake(): { active: boolean } } | undefined;
    let tick: Callback<null> | undefined;

    /** Arming a wake, cut off as `fault` says. */
    const cut = (store: ReturnType<Callback<any>["schedule"]>) =>
      Effect.gen(function* () {
        const stored = pi?.wake().active === true;
        if (fault === "refused" || (fault === "unrenewed" && stored)) {
          yield* storage.put("refused", true);
          return yield* new CallbackError({ callback: "wake", message: "storage unavailable" });
        }
        if ((fault === "evicted" || fault === "raced") && stored) {
          // What Pi wrote is on disk; the wake for it is not.
          yield* storage.sync();
          yield* state.abort("evicted");
          return yield* Effect.never;
        }
        yield* store;
        // Long enough for the alarm to fire while the message is still to be stored.
        if (fault === "raced") yield* Effect.sleep("1 second");
      });

    const FaultyStorage = Layer.effect(
      Pi.Storage,
      Effect.map(Pi.Storage, (inner) => ({
        instance: Effect.map(inner.instance, (instance) => ({
          ...instance,
          ...(instance.callbacks === undefined
            ? {}
            : {
                callbacks: Layer.effect(
                  Callbacks,
                  Effect.map(Callbacks, (callbacks) => ({
                    ...callbacks,
                    make: ((name, handler) =>
                      Effect.map(callbacks.make(name, handler), (callback) => ({
                        ...callback,
                        schedule: (id, options) => cut(callback.schedule(id, options as never)),
                      }))) as typeof callbacks.make,
                  })),
                ).pipe(Layer.provide(instance.callbacks)),
              }),
        })),
      })),
    ).pipe(Layer.provide(PiCloudflare.DurableObjectStorage));

    // Answers after two seconds: longer than a slice, so a wake has to arm the next.
    const EchoLive = Echo.layer(
      Layer.effect(
        LanguageModel.LanguageModel,
        LanguageModel.make({
          generateText: () => Effect.die("unused"),
          streamText: () =>
            Stream.fromEffect(
              Effect.gen(function* () {
                yield* Effect.sleep("2 seconds");
                if (yield* storage.get<boolean>("schedules")) {
                  yield* Effect.orDie(tick!.schedule("tick", { after: 0, payload: null }));
                }
                yield* storage.put("answers", (yield* answers) + 1);
              }).pipe(Effect.provide(RuntimeContext.phantom)),
            ).pipe(
              Stream.flatMap(() =>
                Stream.fromIterable<Response.StreamPartEncoded>([
                  { type: "text-start", id: "t" },
                  { type: "text-delta", id: "t", delta: "ok" },
                  { type: "text-end", id: "t" },
                  { type: "finish", reason: "stop", usage },
                ]),
              ),
            ),
        }),
      ),
    );

    const harness = yield* Pi.Harness({ models: [Echo], alarmSlice: "500 millis" }).pipe(
      Effect.provide(Layer.mergeAll(EchoLive, FaultyStorage)),
    );

    return Effect.gen(function* () {
      const other = yield* Alchemy.makeCallback(
        "tick",
        Effect.fn(function* () {
          yield* storage.put("ticked", yield* answers);
        }),
      );
      tick = other;
      return {
        create: Effect.fn(function* () {
          yield* harness.createConversation({ name: "a" });
        }),
        send: Effect.fn(function* (next: Fault | undefined) {
          pi = yield* harness.raw;
          // `unrenewed` starts once the message has a wake of its own.
          if (next !== "unrenewed") fault = next;
          yield* harness.submit("a", { type: "input", content: "Hi", requestId: "first" });
          fault = next;
        }),
        tick: Effect.fn(function* () {
          yield* other.schedule("tick", { after: 0, payload: null });
        }),
        schedule: Effect.fn(function* () {
          yield* storage.put("schedules", true);
        }),
        read: Effect.fn(function* () {
          return {
            answers: yield* answers,
            alarm: yield* storage.getAlarm(),
            ticked: (yield* storage.get<number>("ticked")) ?? null,
            refused: (yield* storage.get<boolean>("refused")) ?? false,
          } satisfies Read;
        }),
        crash: () => state.abort("crash"),
      };
    }).pipe(Effect.provide(Cloudflare.DurableObjectCallbacks));
  }),
) {}

export default class WakeWorker extends Cloudflare.Worker<WakeWorker>()(
  "WakeWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const sessions = yield* WakeSession;
    return {
      fetch: Effect.gen(function* () {
        const url = new URL((yield* HttpServerRequest).url, "http://wake");
        const [, action, key = ""] = url.pathname.split("/");
        const session = sessions.getByName(key);
        switch (action) {
          case "ready":
            return yield* HttpServerResponse.json({});
          case "create":
            yield* session.create();
            return yield* HttpServerResponse.json({});
          case "send":
            yield* session.send((url.searchParams.get("fault") ?? undefined) as Fault | undefined);
            return yield* HttpServerResponse.json({});
          case "tick":
            yield* session.tick();
            return yield* HttpServerResponse.json({});
          case "schedule":
            yield* session.schedule();
            return yield* HttpServerResponse.json({});
          case "crash":
            yield* Effect.exit(session.crash());
            return yield* HttpServerResponse.json({});
          case "read":
            return yield* HttpServerResponse.json(yield* session.read());
          default:
            return HttpServerResponse.text("not found", { status: 404 });
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }),
) {}

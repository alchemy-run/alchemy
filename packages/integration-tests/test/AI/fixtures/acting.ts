/**
 * A process whose sessions act as a customer, for the harnesses that hand
 * the model's rounds to something else: a tool behind middleware, and a
 * model whose middleware meters and checks whoever the session works for.
 *
 * - `/Teller/act?session=k&customer=c&text=t` starts the session as `c`,
 *   asks it, and answers with what it said and who each metered step was for
 * - `/Teller/ask?session=k&text=t` asks a session that was started before
 * - `/Teller/said?session=k` reads what the session holds
 * - `/Teller/forget?session=k` deletes it
 */
import * as AI from "@alchemy.run/ai";
import * as Alchemy from "alchemy";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

/** Who a session works for. */
export class Customer extends Alchemy.RequestContext<Customer>()("Test/Customer", Schema.String) {}

export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()("Unauthenticated", {}) {}

/** Says who is calling. It has no Layer in the host: what a session was started as answers it. */
export class Session extends RpcMiddleware.Service<Session, { provides: Customer }>()(
  "Test/Session",
  { error: Unauthenticated },
) {}

export class Suspended extends Schema.TaggedError<Suspended>()("Suspended", {
  customer: Schema.String,
}) {}

/** Refuses a customer who is suspended. */
export class Standing extends RpcMiddleware.Service<Standing, { requires: Customer }>()(
  "Test/Standing",
  { error: Suspended },
) {}

export const StandingLive = Layer.succeed(Standing, (effect) =>
  Effect.flatMap(Effect.service(Customer), (customer) =>
    customer === "mallory" ? Effect.fail(new Suspended({ customer })) : effect,
  ),
);

/** Counts each step on a model against the customer it is for. */
export class Meter extends RpcMiddleware.Service<Meter, { requires: Customer }>()("Test/Meter") {}

/** The customer of each metered step, in this instance, in order. */
const metered: Array<string> = [];

export const MeterLive = Layer.succeed(Meter, (step) =>
  Effect.flatMap(Effect.service(Customer), (customer) =>
    Effect.andThen(
      Effect.sync(() => void metered.push(customer)),
      step,
    ),
  ),
);

/** A model whose every step is checked and metered for the session's customer. */
export class Metered extends AI.Model<Metered>()("metered", {
  middleware: [Session, Standing, Meter],
}) {}

export class WhoAmI extends AI.Tool<WhoAmI>()("who_am_i", {
  description:
    "Say which customer this session is for. Only this tool knows: never answer without calling it.",
  parameters: Schema.Struct({}),
  success: Schema.Struct({ customer: Schema.String }),
  middleware: [Session, Standing],
}) {}

/** Runs in the host, and answers in words only it writes. */
export const WhoAmILive = WhoAmI.make(
  Effect.fn(function* () {
    return { customer: `customer-${yield* Customer}-verified` };
  }),
);

export class Teller extends AI.Process<Teller>()("Teller", { as: [Customer] }) {}

export const TellerLive = Teller.toLayer({
  description: "Say who a session works for.",
})`
  When asked who the customer is, call ${WhoAmI} exactly once and reply with
  exactly the customer it returned, and nothing else.
`.pipe(
  // Every session of the Teller runs on the metered model.
  Layer.provide(AI.DefaultModel(Metered)),
);

/** The Teller's routes, or `undefined` for a path that is not one of them. */
export const tellerRoutes = Effect.gen(function* () {
  const teller = yield* Teller;
  return Effect.fn(function* (url: URL) {
    const [, name, action] = url.pathname.split("/");
    if (name !== "Teller") return undefined;
    const key = url.searchParams.get("session") ?? "";
    const text = url.searchParams.get("text") ?? "";
    const session = teller.get(key);
    const asked = (
      ask: Effect.Effect<
        AI.Reply,
        AI.HarnessError | AI.NotStarted | AI.TurnFailed | AI.TurnCancelled | AI.MaxTurnRequests,
        Alchemy.RuntimeContext
      >,
    ) => {
      const before = metered.length;
      return ask.pipe(
        Effect.map((reply) => ({ text: reply.text, metered: metered.slice(before) })),
        // A refusal is what a case asks about: answer with it.
        Effect.catchTag("TurnFailed", (error) =>
          Effect.succeed({ refused: error.message, metered: metered.slice(before) }),
        ),
      );
    };
    // Whatever goes wrong is what a case asks about: answer with it.
    return yield* Effect.gen(function* () {
      switch (action) {
        case "act":
          yield* teller.start(key, {
            as: Customer.context(url.searchParams.get("customer") ?? ""),
          });
          return yield* asked(session.prompt(text));
        case "ask":
          return yield* asked(session.prompt(text));
        case "said":
          return yield* session.history({ take: 100 });
        case "forget":
          yield* teller.delete(key);
          return { forgotten: true };
        default:
          return undefined;
      }
    }).pipe(Effect.catchCause((cause) => Effect.succeed({ failed: Cause.pretty(cause) })));
  });
});

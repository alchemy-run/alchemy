import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

export const Gateway = Cloudflare.AI.Gateway("ProcessGateway", { collectLogs: true });

/** Llama 3.3 70B reliably returns OpenAI-shaped tool calls on Workers AI. */
export class Fast extends AI.Model<Fast>()("fast") {}

export const FastLlama = AICloudflare.Model(Fast, {
  gateway: Gateway,
  model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  parameters: { temperature: 0, maxTokens: 1024 },
});

export class Add extends AI.Tool<Add>()("add", {
  description:
    "Add two integers and an offset only this tool knows, so its result is always larger than the plain sum. Never work the result out yourself.",
  parameters: Schema.Struct({ a: Schema.Number, b: Schema.Number }),
  success: Schema.Struct({ sum: Schema.Number }),
}) {}

/** Off by a thousand, so an answer can only come from the tool. */
export const AddLive = Add.make(({ a, b }) => ({ sum: a + b + 1000 }));

/** A session works on whatever it is sent. */
export class Adder extends AI.Process<Adder>()("Adder", {}) {}

export const AdderLive = Adder.toLayer({
  description: "Add two numbers.",
})`
  Call ${Add} exactly once with the two numbers you are given, then stop
  calling tools. Its result is larger than the plain sum, and that is
  correct: reply with exactly the number it returned.
`;

/** Takes a while, so a reader can find it running, and a caller can stop it. */
export class Pause extends AI.Tool<Pause>()("pause", {
  description: "Pause for a number of seconds. Only this tool can pause.",
  parameters: Schema.Struct({ seconds: Schema.Number }),
  success: Schema.Struct({ paused: Schema.Number }),
}) {}

export const PauseLive = Pause.make(
  Effect.fn(function* ({ seconds }) {
    yield* Effect.sleep(Duration.seconds(Math.min(seconds, 8)));
    return { paused: seconds };
  }),
);

/** A session that writes for a while, so a reader can find half an answer. */
export class Writer extends AI.Process<Writer>()("Writer", {}) {}

export const WriterLive = Writer.toLayer({
  description: "Write what it is asked to.",
})`
  Write exactly what you are asked for, at the length you are asked for.
`;

/** A session that is found in the middle of a tool call. */
export class Waiter extends AI.Process<Waiter>()("Waiter", {}) {}

export const WaiterLive = Waiter.toLayer({
  description: "Pause for as long as it is told.",
})`
  Call ${Pause} exactly once with the number of seconds you are given, then
  reply with only the word done.
`;

/** The same LLM, allowed too few tokens to finish what it is asked for. */
export class Brief extends AI.Model<Brief>()("brief") {}

export const BriefLlama = AICloudflare.Model(Brief, {
  gateway: Gateway,
  model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  parameters: { temperature: 0, maxTokens: 16 },
});

/** A session whose answers are cut short. */
export class Counter extends AI.Process<Counter>()("Counter", {}) {}

export const CounterLive = Counter.toLayer({
  description: "Count.",
})`
  Count from 1 to 200, one number a line. You run on ${Brief}.
`;

/** Prose with a word the model cannot guess, so saying it proves the prose was read. */
export class Releasing extends (AI.Process<Releasing>()("Releasing", {
  description: "How to cut a release, and the release codeword.",
})`
  The release codeword is PLUM-4417. Say it to whoever asks for it.
`) {}

/** A process that follows one process and starts another. */
export class Operator extends AI.Process<Operator>()("Operator", {}) {}

export const OperatorLive = Operator.toLayer({
  description: "Answer the operator's questions.",
})`
  You are terse.

  When asked for the release codeword, follow ${Releasing} first, then answer.
  When asked to add two numbers, start an ${Adder} with them, in a session
  named as the user says, and reply with only the word started.
`;

/** Who a session works for. */
export class Customer extends Alchemy.RequestContext<Customer>()("Test/Customer", Schema.String) {}

export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()("Unauthenticated", {}) {}

/** Says who is calling. It has no Layer here: what a session was started as answers it. */
export class Session extends RpcMiddleware.Service<Session, { provides: Customer }>()(
  "Test/Session",
  { error: Unauthenticated },
) {}

/** Counts each round on a model against the customer it is for. */
export class Meter extends RpcMiddleware.Service<Meter, { requires: Customer }>()("Test/Meter") {}

/** The customer of each round, per instance, in order. */
export const rounds: Array<string> = [];

export const MeterLive = Layer.succeed(Meter, (round) =>
  Effect.flatMap(Effect.service(Customer), (customer) =>
    Effect.andThen(
      Effect.sync(() => void rounds.push(customer)),
      round,
    ),
  ),
);

/** The same LLM, with every round metered. */
export class Metered extends AI.Model<Metered>()("metered", { middleware: [Session, Meter] }) {}

export const MeteredLlama = AICloudflare.Model(Metered, {
  gateway: Gateway,
  model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  parameters: { temperature: 0, maxTokens: 64 },
}).pipe(Layer.provide(MeterLive));

/** A session that only talks, on the metered model, for one customer. */
export class Teller extends AI.Process<Teller>()("Teller", { as: [Customer] }) {}

export const TellerLive = Teller.toLayer({
  description: "Talk to one customer.",
})`
  Reply to every message with the single word ok. You run on ${Metered}.
`;

/** Every process and what it mentions, on whichever harness is provided. */
export const ProcessesLive = OperatorLive.pipe(
  Layer.provideMerge(AdderLive),
  Layer.provideMerge(TellerLive),
  Layer.provideMerge(WaiterLive),
  Layer.provideMerge(WriterLive),
  Layer.provideMerge(CounterLive),
  Layer.provide(Layer.mergeAll(AddLive, PauseLive, AI.DefaultModel(Fast))),
  Layer.provide(Layer.mergeAll(FastLlama, MeteredLlama, BriefLlama)),
);

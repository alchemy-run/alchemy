import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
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

/** A session that is found in the middle of a tool call. */
export class Waiter extends AI.Process<Waiter>()("Waiter", {}) {}

export const WaiterLive = Waiter.toLayer({
  description: "Pause for as long as it is told.",
})`
  Call ${Pause} exactly once with the number of seconds you are given, then
  reply with only the word done.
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

/** Every process and what it mentions, on whichever harness is provided. */
export const ProcessesLive = OperatorLive.pipe(
  Layer.provideMerge(AdderLive),
  Layer.provideMerge(WaiterLive),
  Layer.provide(Layer.mergeAll(AddLive, PauseLive, AI.DefaultModel(Fast))),
  Layer.provide(FastLlama),
);

import * as Domain from "@alchemy.run/domain";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  Charge,
  ChargeBoth,
  Move,
  MoveMoney,
  NotEnough,
  Payout,
  PayOut,
  Purse,
  Received,
  Sent,
} from "./fixtures/Purse.decision.ts";
import { Earned, Owner, Pay, PayMoney, Spent } from "./fixtures/Wallet.decision.ts";

// A decision decides a command over several instances without a platform,
// as the server would for the same states, command and time.

const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");

const purses = (balances: Record<string, readonly [balance: number, version: number]>) =>
  new Map(
    Object.entries(balances).map(([id, [balance, version]]) => [
      `Purse/${id}`,
      { state: { balance }, version },
    ]),
  );

const defect = (cause: Cause.Cause<unknown>) => Cause.squash(cause) as Domain.DefinitionError;

it("a transfer is predicted over both instances, each from its own version", () => {
  const outcome = Move.predict(
    purses({ "p-1": [100, 4], "p-2": [5, 2] }),
    new MoveMoney({ from: "p-1", to: "p-2", amount: 30 }),
    { now, commandId: "c-1" },
  );
  expect(outcome).toEqual({
    _tag: "Accepted",
    events: [new Sent({ amount: 30 }), new Received({ amount: 30 })],
    states: { from: { balance: 70 }, to: { balance: 35 } },
    instances: [
      {
        stream: "Purse/p-1",
        id: "p-1",
        version: 4,
        events: [new Sent({ amount: 30 })],
        envelopes: [
          {
            id: "p-1",
            stream: "Purse/p-1",
            seq: 5,
            at: now,
            commandId: "c-1",
            correlationId: "c-1",
          },
        ],
        state: { balance: 70 },
      },
      {
        stream: "Purse/p-2",
        id: "p-2",
        version: 2,
        events: [new Received({ amount: 30 })],
        envelopes: [
          {
            id: "p-2",
            stream: "Purse/p-2",
            seq: 3,
            at: now,
            commandId: "c-1",
            correlationId: "c-1",
          },
        ],
        state: { balance: 35 },
      },
    ],
  });
});

it("a transfer the decision refuses is predicted as its rejection", () => {
  const outcome = Move.predict(
    purses({ "p-1": [10, 1] }),
    new MoveMoney({ from: "p-1", to: "p-2", amount: 30 }),
    { now },
  );
  expect(outcome).toEqual({ _tag: "Rejected", rejection: new NotEnough() });
});

it("a stream the caller does not give is an instance that never committed", () => {
  const outcome = Move.predict(
    purses({ "p-1": [100, 4] }),
    new MoveMoney({ from: "p-1", to: "p-9", amount: 30 }),
    { now },
  );
  expect(outcome._tag).toBe("Accepted");
  if (outcome._tag !== "Accepted") return;
  expect(outcome.states.to).toEqual({ balance: 30 });
  expect(outcome.instances[1]).toMatchObject({ stream: "Purse/p-9", version: 0 });
  expect(outcome.instances[1]!.envelopes[0]!.seq).toBe(1);
});

it("two names for one instance read it once, and its events fold once", () => {
  const outcome = Charge.predict(
    purses({ "p-1": [10, 3] }),
    new ChargeBoth({ first: "p-1", second: "p-1", fee: 4 }),
    { now },
  );
  expect(outcome._tag).toBe("Accepted");
  if (outcome._tag !== "Accepted") return;
  expect(outcome.states).toEqual({ first: { balance: 2 }, second: { balance: 2 } });
  expect(outcome.instances).toHaveLength(1);
  expect(outcome.instances[0]!.envelopes.map((envelope) => envelope.seq)).toEqual([4, 5]);
});

it("a name that reads several instances gives a state for each", () => {
  const outcome = Payout.predict(
    purses({ "p-1": [100, 1] }),
    new PayOut({ from: "p-1", to: ["p-2", "p-3"], amount: 10 }),
    { now },
  );
  expect(outcome._tag).toBe("Accepted");
  if (outcome._tag !== "Accepted") return;
  expect(outcome.states).toEqual({
    from: { balance: 80 },
    to: [{ balance: 10 }, { balance: 10 }],
  });
});

it("a keyOf that reads the command's context needs it", () => {
  const wallets = new Map([["Wallet/w-1", { state: { balance: 50 }, version: 1 }]]);
  const command = new PayMoney({ to: "w-2", amount: 20 });
  const without = Pay.predict(
    wallets,
    command,
    // A client that forgets its context: the type asks for it.
    { now } as unknown as Parameters<typeof Pay.predict>[2],
  );
  expect(without._tag).toBe("Unpredictable");
  const outcome = Pay.predict(wallets, command, {
    now,
    context: Context.make(Owner, { wallet: "w-1" }),
  });
  expect(outcome).toMatchObject({
    _tag: "Accepted",
    events: [new Spent({ amount: 20 }), new Earned({ amount: 20 })],
    states: { from: { balance: 30 }, to: { balance: 20 } },
  });
});

it("an effectful decide reads the clock as the time it is predicted at", () => {
  class Stamped extends Domain.Event("Stamped", { at: Schema.Number }) {}
  class Stamp extends Domain.Command("Stamp", {
    input: { id: Schema.String },
    events: [Stamped],
  }) {}
  class Clocked extends Domain.Aggregate("Clocked", {
    id: Schema.String,
    state: Schema.Struct({ at: Schema.Number }),
    initial: { at: 0 },
    events: [Stamped],
    evolve: { Stamped: (_, event) => ({ at: event.at }) },
  }) {}
  class Stamping extends Domain.Decision(Stamp, {
    reads: { clocked: Clocked },
    keyOf: (cmd) => ({ clocked: cmd.id }),
    decide: Effect.fn(function* ({ clocked }) {
      return [clocked.record(new Stamped({ at: DateTime.toEpochMillis(yield* DateTime.now) }))];
    }),
  }) {}
  const outcome = Stamping.predict(new Map(), new Stamp({ id: "k-1" }), { now });
  expect(outcome).toMatchObject({
    _tag: "Accepted",
    states: { clocked: { at: DateTime.toEpochMillis(now) } },
  });
});

it("an event the command does not declare is unpredictable, as the server dies on it", () => {
  class SendOnly extends Domain.Command("SendOnly", {
    input: { from: Schema.String, to: Schema.String },
    events: [Sent],
  }) {}
  class Sneaky extends Domain.Decision(SendOnly, {
    reads: { from: Purse, to: Purse },
    keyOf: (cmd) => ({ from: cmd.from, to: cmd.to }),
    decide: ({ from, to }) => [
      from.record(new Sent({ amount: 1 })),
      // A cast past the command's declaration.
      to.record(new Received({ amount: 1 }) as unknown as Sent),
    ],
  }) {}
  const outcome = Sneaky.predict(purses({}), new SendOnly({ from: "p-1", to: "p-2" }), { now });
  expect(outcome._tag).toBe("Unpredictable");
  if (outcome._tag !== "Unpredictable") return;
  expect(defect(outcome.cause).reason).toMatchObject({
    _tag: "UndeclaredDecision",
    returned: "Received",
    list: "events",
  });
});

it("an event the instance's aggregate does not declare is unpredictable", () => {
  class Stray extends Domain.Event("Stray") {}
  class Wander extends Domain.Command("Wander", {
    input: { id: Schema.String },
    events: [Stray],
  }) {}
  class Wandering extends Domain.Decision(Wander, {
    reads: { purse: Purse },
    keyOf: (cmd) => ({ purse: cmd.id }),
    decide: ({ purse }) => [purse.record(new Stray() as unknown as Sent)] as never,
  }) {}
  const outcome = Wandering.predict(purses({}), new Wander({ id: "p-1" }), { now });
  expect(outcome._tag).toBe("Unpredictable");
  if (outcome._tag !== "Unpredictable") return;
  expect(defect(outcome.cause).reason).toMatchObject({
    _tag: "UndeclaredEvent",
    aggregate: "Purse",
    event: "Stray",
  });
});

it("an event not recorded on an instance it read is unpredictable", () => {
  class Loose extends Domain.Decision(
    Domain.Command("Loose", { input: { id: Schema.String }, events: [Sent] }),
    {
      reads: { purse: Purse },
      keyOf: (cmd) => ({ purse: cmd.id }),
      decide: () => [new Sent({ amount: 1 })] as never,
    },
  ) {}
  const outcome = Loose.predict(purses({}), { _tag: "Loose", id: "p-1" } as never, { now });
  expect(outcome._tag).toBe("Unpredictable");
  if (outcome._tag !== "Unpredictable") return;
  expect(defect(outcome.cause).reason).toMatchObject({ _tag: "UnreadRecord", returned: "Sent" });
});

// Where a decision breaks more than one declaration, the server names the
// first it meets, and so does a prediction.

it("an undeclared event before an unread one is named first, as the server checks them in order", () => {
  class Mixed extends Domain.Decision(
    Domain.Command("Mixed", { input: { id: Schema.String }, events: [Sent] }),
    {
      reads: { purse: Purse },
      keyOf: (cmd) => ({ purse: cmd.id }),
      decide: ({ purse }) =>
        [purse.record(new Received({ amount: 1 })), new Sent({ amount: 1 })] as never,
    },
  ) {}
  const outcome = Mixed.predict(purses({}), { _tag: "Mixed", id: "p-1" } as never, { now });
  expect(outcome._tag).toBe("Unpredictable");
  if (outcome._tag !== "Unpredictable") return;
  expect(defect(outcome.cause).reason).toMatchObject({
    _tag: "UndeclaredDecision",
    returned: "Received",
    list: "events",
  });
});

it("of two instances given events their aggregate does not declare, the first stream is named", () => {
  class Early extends Domain.Event("Early") {}
  class Late extends Domain.Event("Late") {}
  class Scatter extends Domain.Command("Scatter", {
    input: { from: Schema.String, to: Schema.String },
    events: [Early, Late],
  }) {}
  class Scattering extends Domain.Decision(Scatter, {
    reads: { from: Purse, to: Purse },
    keyOf: (cmd) => ({ from: cmd.from, to: cmd.to }),
    // Recorded on p-2 first; the server checks Purse/p-1 first.
    decide: ({ from, to }) =>
      [
        from.record(new Early() as unknown as Sent),
        to.record(new Late() as unknown as Sent),
      ] as never,
  }) {}
  const outcome = Scattering.predict(purses({}), new Scatter({ from: "p-2", to: "p-1" }), { now });
  expect(outcome._tag).toBe("Unpredictable");
  if (outcome._tag !== "Unpredictable") return;
  expect(defect(outcome.cause).reason).toMatchObject({ _tag: "UndeclaredEvent", event: "Late" });
});

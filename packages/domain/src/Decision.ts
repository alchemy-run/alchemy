import { runInstantly } from "@alchemy.run/formal-effect/Instant";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Schema from "effect/Schema";
import type * as Aggregate from "./Aggregate.ts";
import type { InstanceOf, SendOptions } from "./Aggregate.ts";
import type { Annotations } from "./Annotations.ts";
import type * as Command from "./Command.ts";
import {
  DefinitionError,
  UndeclaredDecision,
  UndeclaredEvent,
  UnhandledCommand,
  UnreadRecord,
} from "./DefinitionError.ts";
import { decidedAt, judge, NeverSettles, settle } from "./internal.ts";
import { memo, type Thunk } from "./Thunk.ts";

const RecordedOn = Symbol.for("alchemy/Domain/Decision/RecordedOn");

/**
 * An event a decision records on one of the instances it read, made with
 * that instance's `record`.
 */
export interface Recorded<E = unknown> {
  readonly event: E;
  /** The stream of the instance the event is recorded on. */
  readonly [RecordedOn]: string;
}

/** Record `event` on the instance with this `stream`. @internal */
export const recorded = <E>(stream: string, event: E): Recorded<E> => ({
  event,
  [RecordedOn]: stream,
});

/** The stream a recorded event goes to; `undefined` for any other value. @internal */
export const recordedOn = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null && RecordedOn in value
    ? (value as Recorded)[RecordedOn]
    : undefined;

/**
 * One aggregate instance a decision read: its state as of its latest commit,
 * and `record` to record an event on it.
 */
export interface Read<A extends Aggregate.Any> {
  /** The instance's id. */
  readonly id: Aggregate.IdOf<A>;
  /** Its stream, e.g. `Account/a-1`. */
  readonly stream: string;
  /** Its state: `initial` for an instance that has never committed. */
  readonly state: Aggregate.StateOf<A>;
  /** Its version: `0` for an instance that has never committed. */
  readonly version: number;
  /** Record an event on this instance. It folds it with its own `evolve`. */
  readonly record: <E extends Aggregate.EventOf<A>>(event: E) => Recorded<E>;
}

/**
 * The aggregates a decision reads, each under a name `decide` reads it by:
 * an aggregate for one instance of it, `Schema.Array(Aggregate)` for several.
 */
export type Reads = {
  readonly [name: string]: Readable | Schema.$Array<Readable>;
};

/** An aggregate class, which is also the Schema of its id. */
type Readable = Aggregate.Any & Schema.Constraint;

/** The aggregate one entry in `reads` is of. */
export type AggregateOf<X> =
  X extends Schema.$Array<infer A extends Readable> ? A : X extends Readable ? X : never;

/** Each name in `reads`, with the aggregate it reads. */
export type AggregatesOf<R extends Reads> = { readonly [N in keyof R]: AggregateOf<R[N]> };

/** One `T` for a name that reads one instance, an array for one that reads several. */
type OneOrMany<X, T> = X extends Schema.$Array<Readable> ? ReadonlyArray<T> : T;

/**
 * The instances one command involves: for each name in `reads`, the id of
 * its instance, or an array of ids for a name that reads several.
 */
export type KeysOf<R extends Reads> = {
  readonly [N in keyof R]: OneOrMany<R[N], Aggregate.IdOf<AggregateOf<R[N]>>>;
};

/** What `decide` receives for the instances `keyOf` names. */
export type ReadsOf<R extends Reads> = {
  readonly [N in keyof R]: OneOrMany<R[N], Read<AggregateOf<R[N]>>>;
};

/** The state of each instance `keyOf` names, after the decision's events. */
export type StatesOf<R extends Reads> = {
  readonly [N in keyof R]: OneOrMany<R[N], Aggregate.StateOf<AggregateOf<R[N]>>>;
};

/**
 * One step a decision takes: every instance it read, before and after what it
 * recorded, with the command and the events.
 */
export interface Transition<States, Cmd, Ev> {
  /** Each instance's state as the decision read it, under its name in `reads`. */
  readonly before: States;
  /** Each instance's state after the events recorded on it. */
  readonly after: States;
  readonly command: Cmd;
  /** Every event, in the order `decide` recorded them. */
  readonly events: ReadonlyArray<Ev>;
}

/** Context passed to a decision's `decide`. */
export interface DecideContext {
  /** The id the command was sent with; its events' envelopes carry it too. */
  readonly commandId: string;
  /** The time the command is being handled. Controlled by stories via `clock`. */
  readonly now: DateTime.Utc;
}

/**
 * What a decision's `decide` returns: events recorded on the instances it
 * read, a rejection, or an Effect of either. The Effect may read what the
 * command's middleware provides.
 */
export type Outcome<C extends Command.Any> =
  | ReadonlyArray<Recorded<InstanceOf<C["events"][number]>>>
  | InstanceOf<C["rejects"][number]>
  | Effect.Effect<
      ReadonlyArray<Recorded<InstanceOf<C["events"][number]>>>,
      InstanceOf<C["rejects"][number]>,
      Command.ContextOf<C>
    >;

type ReplyOf<C extends Command.Any> = C["reply"] extends Schema.Top ? C["reply"]["Type"] : void;

/**
 * The definition of a decision: the aggregates it reads, the instances of
 * them its command involves, and what it records on them.
 */
export type Definition<C extends Command.Any, R extends Reads> = {
  /**
   * The aggregates the decision reads, each under a name: the aggregate for
   * one instance of it, `Schema.Array(Aggregate)` for several. Known without
   * a command, so a model can check that it hosts every one of them.
   */
  readonly reads: R;
  /**
   * The instances a command involves: an id for each name in `reads`, or an
   * array of ids for a name that reads several. They are read together, and
   * nothing commits unless every one of them is still as it was read. It
   * may be an `Effect.fn` that reads the context the command's middleware
   * provides, as `decide` does, so a command for the caller's own instance
   * needs no id for it in its input. It may require nothing else.
   */
  readonly keyOf: (
    command: InstanceOf<C>,
  ) => KeysOf<R> | Effect.Effect<KeysOf<R>, never, Command.ContextOf<C>>;
  /**
   * Decide the command against every instance it read: the events to record
   * (each on one instance, with its `record`), an empty array for an accepted
   * no-op, or one of the command's rejections. It may be an `Effect.fn` that
   * reads what the command's middleware provides, and may require nothing
   * else.
   */
  readonly decide: (
    reads: ReadsOf<R>,
    command: InstanceOf<C>,
    context: DecideContext,
  ) => Outcome<C>;
  /**
   * Rules that hold for every step the decision takes, each named and given
   * the states it read, the command, the events it recorded and the states
   * after: `true` while the rule holds. They say what holds of the instances
   * together, which no one aggregate's rule can: that a transfer takes from
   * one account what it gives the other. One reads no request context: a rule
   * about who sent the command reads the event that recorded them.
   * `Prove.decision` proves that `decide` can't break one.
   */
  readonly transitions?: {
    readonly [name: string]: (
      step: Transition<StatesOf<R>, InstanceOf<C>, InstanceOf<C["events"][number]>>,
    ) => boolean | Effect.Effect<boolean>;
  };
} & (C["reply"] extends Schema.Top
  ? {
      /** The command's reply, from each instance's state after the events. */
      readonly reply: (
        states: StatesOf<R>,
        events: ReadonlyArray<InstanceOf<C["events"][number]>>,
      ) => ReplyOf<C>;
    }
  : { readonly reply?: never });

/** What a `keyOf` gives, whatever it reads: an id, or ids, for each name. */
export type Keys = { readonly [name: string]: string | ReadonlyArray<string> };

/**
 * The ids a decision's `keyOf` gives for a command, with the command's
 * context for a `keyOf` that reads it.
 *
 * @internal
 */
export const keysOf = (
  definition: AnyDefinition,
  command: unknown,
  context: Context.Context<never>,
): Effect.Effect<Keys> => {
  const keys = definition.keyOf(command);
  return Effect.isEffect(keys)
    ? Effect.provideContext(keys, context as Context.Context<unknown>)
    : Effect.succeed(keys);
};

/**
 * {@link keysOf}, settled at once: `undefined` when `keyOf` reads a context
 * that was not given, or waits.
 *
 * @internal
 */
export const keysNow = (
  definition: AnyDefinition,
  command: unknown,
  context: Context.Context<never>,
): Keys | undefined => {
  const exit = runInstantly(keysOf(definition, command, context));
  return exit !== undefined && Exit.isSuccess(exit) ? exit.value : undefined;
};

/**
 * The state and version of each stream a decision may read, by stream:
 * `Account/a-1`. A stream that is absent is an instance that never
 * committed: `decide` reads it as `initial`, at version `0`.
 */
export type PredictStates = {
  readonly [stream: string]: { readonly state: unknown; readonly version: number };
};

/**
 * Options for {@link predict}: what the server would give `keyOf` and
 * `decide`. A command with middleware needs `context`: what its middleware
 * provides, from a client-side Layer of the same services.
 */
export type PredictOptions<R = never> = PredictBase &
  ([R] extends [never]
    ? { readonly context?: Context.Context<never> }
    : { readonly context: Context.Context<R> });

interface PredictBase {
  /** The time the command is decided at (the server stamps commands with its clock). */
  readonly now: DateTime.Utc;
  /** The id the command will be sent with, for `decide` and the predicted envelopes. Defaults to `""`. */
  readonly commandId?: string;
  /** Defaults to the command id. */
  readonly correlationId?: string;
}

/** One instance a predicted decision read, and what it would record on it. */
export interface PredictedInstance<Ev = { readonly _tag: string }> {
  /** Its stream, e.g. `Account/a-1`. */
  readonly stream: string;
  /** Its id. */
  readonly id: string;
  /** Its version before the decision: `0` for one that never committed. */
  readonly version: number;
  /** The events recorded on it, in the order `decide` recorded them: empty when it was only read. */
  readonly events: ReadonlyArray<Ev>;
  /** One envelope per event, as the server would stamp it (`seq` from `version`). */
  readonly envelopes: ReadonlyArray<Aggregate.Envelope>;
  /** Its state after its events. */
  readonly state: unknown;
}

/**
 * What a decision would do with a command, decided locally: the events it
 * would record and each instance's state after them, the rejection it would
 * return, or `Unpredictable` when only the server can tell. `cause` says why:
 * `keyOf` or `decide` waited on something asynchronous or read a context it
 * was not given, `decide` died, or it broke its command's declaration through
 * a cast (a `DefinitionError`, which the server dies on).
 */
export type Prediction<R extends Reads = Reads, Ev = { readonly _tag: string }, Rej = unknown> =
  | {
      readonly _tag: "Accepted";
      /** Every event, in the order `decide` recorded them. */
      readonly events: ReadonlyArray<Ev>;
      /** Each instance's state after its events, by name: what `reply` and a transition's `after` get. */
      readonly states: StatesOf<R>;
      /** Every instance read, each once, in stream order. */
      readonly instances: ReadonlyArray<PredictedInstance<Ev>>;
    }
  | { readonly _tag: "Rejected"; readonly rejection: Rej }
  | { readonly _tag: "Unpredictable"; readonly cause: Cause.Cause<unknown> };

/**
 * Run a decision's own `keyOf` and `decide`, and each instance's `evolve` on
 * what it records, without a platform: the same events and states, or the
 * same rejection, as the server for the same states, command and time. Use
 * it to show a command over several instances before the server answers, or
 * to decide it where the caller already holds the states.
 *
 * Two names that `keyOf` gives one id read one instance: `decide` sees it
 * under both, and its events fold once. An effectful `keyOf` or `decide`
 * runs here synchronously, with `options.context`, as the kernel runs it: a
 * rejection fails with itself, and one that suspends or dies gives
 * `Unpredictable`.
 */
export const predict = (
  decision: Any,
  states: PredictStates,
  command: { readonly _tag: string },
  options: PredictOptions,
): Prediction => {
  const { definition: def, command: cls, decisionName: name } = decision;
  const commandId = options.commandId ?? "";
  const correlationId = options.correlationId ?? commandId;
  const context = (options.context ?? Context.empty()) as Context.Context<unknown>;
  if (command._tag !== cls.tag)
    return broken(new UnhandledCommand({ aggregate: name, command: command._tag }));
  // The instances the command is for, as the server reads them.
  const keys = instantly(keysOf(def, command, context));
  if (Exit.isFailure(keys)) return unpredictable(keys.cause);
  // Each instance once, however many names stand for it.
  const read = new Map<string, { readonly aggregate: Aggregate.Any; readonly seen: Seen }>();
  const streams = Object.fromEntries(
    Object.entries(decision.reads).map(([key, aggregate]) => {
      const streamOf = (id: string) => {
        const stream = `${aggregate.aggregateName}/${id}`;
        if (read.has(stream)) return stream;
        const stored = states[stream];
        read.set(stream, {
          aggregate,
          seen: {
            id,
            stream,
            state: stored ? stored.state : aggregate.definition.initial,
            version: stored?.version ?? 0,
            record: (event) => recorded(stream, event),
          },
        });
        return stream;
      };
      const id = keys.value[key]!;
      return [key, typeof id === "string" ? streamOf(id) : id.map(streamOf)];
    }),
  );
  const decided = def.decide(
    byName(streams, (stream) => read.get(stream)!.seen),
    command,
    {
      commandId,
      now: options.now,
    },
  );
  // A decide that sleeps or runs fibers is run on time that passes at once.
  const settled = Effect.isEffect(decided)
    ? decidedAt(decided, options.now).pipe(Effect.provideContext(context), instantly, settle)
    : ({ _tag: "Decided", decision: decided } as const);
  if (settled._tag === "Failed") return unpredictable(settled.cause);
  const outcome = settled.decision;
  if (!Array.isArray(outcome)) {
    // A rejection, against the command's declaration.
    const judged = judge(name, cls, outcome);
    return judged._tag === "Undeclared"
      ? judged.error.pipe(Cause.die, unpredictable)
      : (judged as Extract<typeof judged, { readonly _tag: "Rejected" }>);
  }
  // Each event in the order recorded, as the server checks them: recorded on
  // an instance it read, and declared by the command.
  const records: Array<{ readonly stream: string; readonly event: { readonly _tag: string } }> = [];
  for (const item of outcome as ReadonlyArray<unknown>) {
    const stream = recordedOn(item);
    if (stream === undefined || !read.has(stream))
      return broken(
        new UnreadRecord({
          decision: name,
          returned: String((item as { readonly _tag?: string } | null)?._tag ?? item),
        }),
      );
    const event = (item as Recorded<{ readonly _tag: string }>).event;
    if (!cls.events.some((declared) => declared.tag === event._tag))
      return broken(
        new UndeclaredDecision({
          aggregate: name,
          command: cls.tag,
          returned: event._tag,
          list: "events",
        }),
      );
    records.push({ stream, event });
  }
  // Then each instance in stream order: every event declared by its aggregate.
  const ordered = [...read.keys()].sort();
  for (const stream of ordered) {
    const { aggregate } = read.get(stream)!;
    const stray = records.find(
      (record) =>
        record.stream === stream &&
        !aggregate.definition.events.some((declared) => declared.tag === record.event._tag),
    );
    if (stray)
      return broken(
        new UndeclaredEvent({ aggregate: aggregate.aggregateName, event: stray.event._tag }),
      );
  }
  const instances = ordered.map((stream): PredictedInstance => {
    const { aggregate, seen } = read.get(stream)!;
    const events = records.filter((record) => record.stream === stream).map((r) => r.event);
    const envelopes = events.map((_, index): Aggregate.Envelope => ({
      id: seen.id,
      stream,
      seq: seen.version + index + 1,
      at: options.now,
      commandId,
      correlationId,
    }));
    const evolve = aggregate.definition.evolve as unknown as Readonly<Record<string, Fold>>;
    return {
      stream,
      id: seen.id,
      version: seen.version,
      events,
      envelopes,
      state: events.reduce(
        (state, event, index) => evolve[event._tag]!(state, event, envelopes[index]!),
        seen.state,
      ),
    };
  });
  const after = new Map(instances.map((instance) => [instance.stream, instance.state]));
  return {
    _tag: "Accepted",
    events: records.map((record) => record.event),
    states: byName(streams, (stream) => after.get(stream)) as StatesOf<Reads>,
    instances,
  };
};

/** What `decide` sees of one instance it read. */
interface Seen {
  readonly id: string;
  readonly stream: string;
  readonly state: unknown;
  readonly version: number;
  readonly record: (event: unknown) => Recorded;
}

type Fold = (state: unknown, event: unknown, envelope: Aggregate.Envelope) => unknown;

const unpredictable = (cause: Cause.Cause<unknown>): Prediction => ({
  _tag: "Unpredictable",
  cause,
});

/** The server dies on a decision that breaks its declarations. */
const broken = (reason: DefinitionError["reason"]): Prediction =>
  new DefinitionError({ reason }).pipe(Cause.die, unpredictable);

/** Run an Effect on time that passes at once: one that never settles dies. */
const instantly = <A, E>(effect: Effect.Effect<A, E>): Exit.Exit<A, E> =>
  runInstantly(effect) ?? Exit.die(new NeverSettles());

/**
 * A value for each name in `reads`, of its instance or of each of its
 * instances, from the stream (or streams) each name stands for.
 *
 * @internal
 */
export const byName = <A>(
  streams: Readonly<Record<string, string | ReadonlyArray<string>>>,
  of: (stream: string) => A,
): Readonly<Record<string, A | ReadonlyArray<A>>> =>
  Object.fromEntries(
    Object.entries(streams).map(([name, stream]) => [
      name,
      typeof stream === "string" ? of(stream) : stream.map(of),
    ]),
  );

/** The widened shape of every {@link Definition}. */
export interface AnyDefinition {
  readonly reads: Reads;
  readonly keyOf: (command: any) => Keys | Effect.Effect<Keys, never, any>;
  readonly decide: (reads: any, command: any, context: DecideContext) => unknown;
  readonly transitions?:
    | { readonly [name: string]: (step: any) => boolean | Effect.Effect<boolean> }
    | undefined;
  readonly reply?: ((states: any, events: ReadonlyArray<any>) => unknown) | undefined;
}

/** One stream a decision committed to, and its version after the commit. */
export interface Commit {
  /** The stream, e.g. `Account/a-1`. */
  readonly stream: string;
  /** The stream's version (last sequence number) after the decision. */
  readonly version: number;
}

/** The outcome of a successfully handled command a decision implements. */
export interface Receipt<Ev = unknown, Reply = unknown> {
  /** Every stream the decision read, with its version after the decision. */
  readonly commits: ReadonlyArray<Commit>;
  /** The events committed, in the order `decide` recorded them. */
  readonly events: ReadonlyArray<Ev>;
  /** The command's reply, if it declares one. */
  readonly reply: Reply;
}

/**
 * The runtime API of a decision, obtained with `yield* MyDecision`.
 *
 * **Example:** Sending the command a decision implements
 * ```typescript
 * const registration = yield* Registration;
 * yield* registration.send(new RegisterCustomer({ customerId, name: "Sam", username }));
 * ```
 */
export interface Client<C extends Command.Any> {
  /**
   * Send the command. Succeeds with a {@link Receipt} once every event is
   * committed, or fails with one of the command's rejections, in which case
   * nothing was recorded.
   */
  readonly send: (
    command: InstanceOf<C>,
    options?: SendOptions,
  ) => Effect.Effect<
    Receipt<InstanceOf<C["events"][number]>, ReplyOf<C>>,
    InstanceOf<C["rejects"][number]>,
    Command.ContextOf<C>
  >;
}

/** The untyped form of {@link Client} the framework implements. @internal */
export interface ClientImpl {
  readonly send: (
    command: { readonly _tag: string },
    options?: SendOptions,
  ) => Effect.Effect<Receipt, unknown>;
}

/** Type-level identity of a decision in an Effect's requirements. */
export interface Key<Name extends string> {
  readonly "~alchemy/Domain/Decision": Name;
}

/** Structural constraint satisfied by every decision class. */
export interface Any extends Context.Key<unknown, unknown> {
  readonly kind: "Decision";
  readonly annotations: Annotations;
  /** The tag of the command it implements. */
  readonly decisionName: string;
  readonly command: Command.Any;
  /** The aggregate behind each name `decide` reads instances by. */
  readonly reads: { readonly [name: string]: Aggregate.Any };
  readonly definition: AnyDefinition;
}

/** The class type returned by {@link make}. */
export interface DecisionClass<
  C extends Command.Any,
  R extends Reads = Reads,
> extends Context.ServiceClass<Key<C["tag"]>, string, Client<C>> {
  readonly kind: "Decision";
  readonly annotations: Annotations;
  readonly decisionName: C["tag"];
  readonly command: C;
  /** Each name in `reads`, with the aggregate it reads. */
  readonly reads: AggregatesOf<R>;
  readonly definition: AnyDefinition;
  /**
   * Decide the command locally, with this decision's own `keyOf` and
   * `decide` and each instance's `evolve`: the events and states, or the
   * rejection, the server would give for the same states and time. `states`
   * holds the state and version of each stream it may read; one left out is
   * an instance that never committed. See {@link predict}.
   *
   * **Example:** Show a transfer before the bank answers
   * ```typescript
   * const outcome = Transfer.predict(
   *   { "Account/a-1": { state: { balance: 100 }, version: 4 } },
   *   new TransferMoney({ from: "a-1", to: "a-2", amount: 30 }),
   *   { now },
   * );
   * if (outcome._tag === "Rejected") showError(outcome.rejection); // InsufficientFunds
   * if (outcome._tag === "Accepted") showPending(outcome.states.from, outcome.states.to);
   * ```
   */
  predict(
    states: PredictStates,
    command: InstanceOf<C>,
    options: PredictOptions<Command.ContextOf<C>>,
  ): Prediction<R, InstanceOf<C["events"][number]>, InstanceOf<C["rejects"][number]>>;
}

/**
 * A command decided against several aggregate instances at once. It reads
 * the instances the command names, decides against all of their states
 * together, and records events on them. Every event commits, or none does:
 * a transfer never debits one account without crediting the other.
 *
 * A decision keeps no state of its own. Each instance folds what is recorded
 * on it with its own `evolve`, so views, projections and policies see those
 * events like any other.
 *
 * ### Deciding across aggregates
 * The command's input names every instance it involves.
 *
 * **Example:** A transfer between two accounts
 * ```typescript
 * import * as Domain from "@alchemy.run/domain";
 * import * as Schema from "effect/Schema";
 *
 * export const AccountId = Schema.String.pipe(Schema.brand("AccountId"));
 *
 * export class TransferSent extends Domain.Event("TransferSent", { amount: Schema.Int }) {}
 * export class TransferReceived extends Domain.Event("TransferReceived", { amount: Schema.Int }) {}
 * export class InsufficientFunds extends Domain.Rejection("InsufficientFunds") {}
 *
 * export class TransferMoney extends Domain.Command("TransferMoney", {
 *   input: { from: AccountId, to: AccountId, amount: Schema.Int },
 *   events: [TransferSent, TransferReceived],
 *   rejects: [InsufficientFunds],
 * }) {}
 *
 * export class Account extends Domain.Aggregate("Account", {
 *   id: AccountId,
 *   state: Schema.Struct({ balance: Schema.Int }),
 *   initial: { balance: 0 },
 *   events: [TransferSent, TransferReceived],
 *   evolve: {
 *     TransferSent: (account, e) => ({ balance: account.balance - e.amount }),
 *     TransferReceived: (account, e) => ({ balance: account.balance + e.amount }),
 *   },
 * }) {}
 *
 * export class Transfer extends Domain.Decision(TransferMoney, {
 *   reads: { from: Account, to: Account },
 *   keyOf: (cmd) => ({ from: cmd.from, to: cmd.to }),
 *   decide: ({ from, to }, cmd) =>
 *     cmd.amount > from.state.balance
 *       ? new InsufficientFunds()
 *       : [
 *           from.record(new TransferSent({ amount: cmd.amount })),
 *           to.record(new TransferReceived({ amount: cmd.amount })),
 *         ],
 * }) {}
 * ```
 *
 * `reads` names the aggregates and `keyOf` the instance of each a command
 * is for. A model checks that it hosts every aggregate in `reads`.
 *
 * ### Reading several instances under one name
 * An aggregate class is also the Schema of its id, so `Schema.Array(Account)`
 * in `reads` reads several accounts under one name. `keyOf` gives an array of
 * ids for it, and `decide` receives an array.
 *
 * **Example:** Paying out to many accounts
 * ```typescript
 * export class PayOut extends Domain.Command("PayOut", {
 *   input: { from: AccountId, to: Schema.Array(AccountId), amount: Schema.Int },
 *   events: [TransferSent, TransferReceived],
 * }) {}
 *
 * export class Payout extends Domain.Decision(PayOut, {
 *   reads: { from: Account, to: Schema.Array(Account) },
 *   keyOf: (cmd) => ({ from: cmd.from, to: cmd.to }),
 *   decide: ({ from, to }, cmd) =>
 *     to.flatMap((account) => [
 *       from.record(new TransferSent({ amount: cmd.amount })),
 *       account.record(new TransferReceived({ amount: cmd.amount })),
 *     ]),
 * }) {}
 * ```
 *
 * ### Reading an instance by who is asking
 * `keyOf` may be an `Effect.fn` that reads the context the command's
 * middleware provides. The command then names no id for the caller's own
 * instance, so no client, CLI or tool can ask for another's.
 *
 * **Example:** A transfer out of the caller's own account
 * ```typescript
 * export class SendMoney extends Domain.Command("SendMoney", {
 *   middleware: [Session], // provides CurrentOwner
 *   input: { to: AccountId, amount: Schema.Int },
 *   events: [TransferSent, TransferReceived],
 *   rejects: [InsufficientFunds],
 * }) {}
 *
 * export class Sending extends Domain.Decision(SendMoney, {
 *   reads: { from: Account, to: Account },
 *   keyOf: Effect.fn(function* (cmd) {
 *     return { from: (yield* CurrentOwner).account, to: cmd.to };
 *   }),
 *   decide: ({ from, to }, cmd) =>
 *     cmd.amount > from.state.balance
 *       ? new InsufficientFunds()
 *       : [
 *           from.record(new TransferSent({ amount: cmd.amount })),
 *           to.record(new TransferReceived({ amount: cmd.amount })),
 *         ],
 * }) {}
 * ```
 *
 * ### Stating what it must keep
 * `transitions` are rules about the step: the states the decision read,
 * before and after, with the command and the events. Nothing runs one when a
 * command arrives. `Verify.model` and `Prove.decision` prove that `decide`
 * can't break one, and that it keeps the rules of each aggregate it records
 * on.
 *
 * **Example:** A transfer creates no money
 * ```typescript
 * export class Transfer extends Domain.Decision(TransferMoney, {
 *   reads: { from: Account, to: Account },
 *   keyOf: (cmd) => ({ from: cmd.from, to: cmd.to }),
 *   decide: ({ from, to }, cmd) =>
 *     cmd.amount > from.state.balance
 *       ? new InsufficientFunds()
 *       : [
 *           from.record(new TransferSent({ amount: cmd.amount })),
 *           to.record(new TransferReceived({ amount: cmd.amount })),
 *         ],
 *   transitions: {
 *     MoneyIsConserved: ({ before, after }) =>
 *       after.from.balance + after.to.balance === before.from.balance + before.to.balance,
 *   },
 * }) {}
 * ```
 *
 * ### Hosting and sending
 * List the decision in its model. The class is a service tag: `yield*` it
 * for its client.
 *
 * **Example:** Sending the command
 * ```typescript
 * export class Bank extends Domain.Model("Bank", {
 *   aggregates: [Account],
 *   decisions: [Transfer],
 * }) {}
 *
 * const transfer = yield* Transfer;
 * yield* transfer.send(new TransferMoney({ from, to, amount: 30 }));
 * ```
 *
 * ### Authorizing in decide
 * `decide` can be an `Effect.fn` that reads what its command's middleware
 * provides.
 *
 * **Example:** Only the owner may send
 * ```typescript
 * decide: Effect.fn(function* ({ from, to }, cmd) {
 *   const actor = yield* CurrentActor;
 *   if (actor.customerId !== from.state.owner) return yield* new NotOwner();
 *   return [
 *     from.record(new TransferSent({ amount: cmd.amount })),
 *     to.record(new TransferReceived({ amount: cmd.amount })),
 *   ];
 * }),
 * ```
 *
 * @primitive
 */
export const make = <C extends Command.Any, const R extends Reads>(
  command: C,
  definition: Thunk<Definition<C, R>>,
  annotations: Annotations = {},
): DecisionClass<C, R> => {
  const given = memo(definition);
  const aggregates = memo(
    () =>
      Object.fromEntries(
        Object.entries(given().reads).map(([name, read]) => [
          name,
          "kind" in read ? read : (read as Schema.$Array<Readable>).value,
        ]),
      ) as AggregatesOf<R>,
  );
  const Tag = Context.Service<Key<C["tag"]>, Client<C>>()(`alchemy/Domain/Decision/${command.tag}`);
  return class extends Tag {
    static readonly kind = "Decision" as const;
    static readonly annotations: Annotations = annotations;
    static readonly decisionName: C["tag"] = command.tag;
    static readonly command: C = command;
    static get reads(): AggregatesOf<R> {
      return aggregates();
    }
    static get definition(): AnyDefinition {
      return given() as unknown as AnyDefinition;
    }
    /** Decide the command locally. See {@link predict}. */
    static predict(
      this: Any,
      states: PredictStates,
      command: { readonly _tag: string },
      options: PredictOptions,
    ) {
      return predict(this, states, command, options);
    }
  } as unknown as DecisionClass<C, R>;
};

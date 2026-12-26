import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Aggregate from "../../Aggregate.ts";
import { decodeEnvelope } from "../../Kernel.ts";
import type * as Model from "../../Model.ts";
import type { StoredEvent } from "../../Platform.ts";
import type * as Relation from "../../Relation.ts";

/** What one instance recorded, as its platform stores it: oldest first. */
export interface Instance {
  /** The aggregate's name: `Account`. */
  readonly aggregate: string;
  readonly id: string;
  /** Each event as stored, with its envelope: what a platform's `events(id)` gives. */
  readonly events: ReadonlyArray<StoredEvent>;
}

/** One place what was recorded is not what the model says can be. */
export interface Break {
  /**
   * `event`: an event the aggregate does not declare, or one its schema does
   * not read. `order`: events out of the order they were numbered in.
   * `state`: a state its schema does not allow. `invariant`: a rule of the
   * aggregate. `model`: a rule of the model. `relation`: one of its relations.
   */
  readonly kind: "event" | "order" | "state" | "invariant" | "model" | "relation";
  /** `Account.NeverOverdrawn`, or `Bank.NoTransferLeftPending`: none for an event or an order. */
  readonly rule?: string;
  /** `Account/acct-1`: the instance, where it is of one. */
  readonly instance?: string;
  /** The event it was first seen after, by its number in the instance's log. */
  readonly seq?: number;
  readonly said: string;
}

export interface Report {
  readonly model: string;
  readonly instances: number;
  readonly events: number;
  /** The commands those events were recorded by: a rule is held to where each one ended. */
  readonly commands: number;
  readonly breaks: ReadonlyArray<Break>;
  /** What recorded events cannot say, and so what was not held to them. */
  readonly left: ReadonlyArray<string>;
}

/** What a model declares of itself beyond its parts, each by name. */
interface Rules {
  readonly invariants: Readonly<Record<string, (model: never) => boolean>>;
  readonly eventually: Readonly<Record<string, (model: never) => boolean>>;
  readonly relations: Readonly<Record<string, Relation.Any>>;
}

interface Definition {
  readonly state: Schema.Top;
  readonly initial: unknown;
  readonly events: ReadonlyArray<Schema.Top & { readonly tag: string }>;
  readonly evolve: Readonly<Record<string, (...args: ReadonlyArray<never>) => unknown>>;
  readonly invariants?: Readonly<Record<string, (state: never) => boolean>>;
  readonly transitions?: Readonly<Record<string, unknown>>;
}

const shown = (value: unknown): string => {
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text.length > 200 ? `${text.slice(0, 200)}…` : text;
};

/**
 * Fold what each instance recorded through the model's own `evolve`, and hold
 * the model's rules to every state on the way.
 *
 * Nothing is decided again: the events are taken as what happened. So this
 * says whether what a platform stored is something the model as it is written
 * now could have recorded, and whether the rules it is verified against held
 * of it. A break is one of three things, and each is worth knowing: the
 * platform stored something the model did not decide, the model has changed
 * since and no longer reads its own history, or a rule that was only checked
 * is false further on than a search looked.
 */
export const check = Effect.fn(function* (given: Model.Any, recorded: ReadonlyArray<Instance>) {
  // The rules a model class holds, which the type of any model does not say.
  const model = given as Model.Any & Rules;
  const breaks: Array<Break> = [];
  const aggregates = new Map(
    (model.aggregates as ReadonlyArray<Aggregate.Any>).map((cls) => [cls.aggregateName, cls]),
  );
  /** Each instance as a rule of the model is given it, by its aggregate. */
  const world: Record<
    string,
    Array<{ id: string; state: unknown; events: ReadonlyArray<unknown> }>
  > = {};
  for (const name of aggregates.keys()) world[name] = [];
  let events = 0;
  let commands = 0;
  let transitions = false;

  for (const instance of recorded) {
    const cls = aggregates.get(instance.aggregate);
    const at = `${instance.aggregate}/${instance.id}`;
    if (!cls) {
      breaks.push({
        kind: "event",
        instance: at,
        said: `${at} is of an aggregate ${model.modelName} does not have`,
      });
      continue;
    }
    const definition = cls.definition as unknown as Definition;
    transitions ||= Object.keys(definition.transitions ?? {}).length > 0;
    const fits = Schema.decodeUnknownExit(Schema.toCodecJson(definition.state) as never);
    const encode = Schema.encodeUnknownExit(Schema.toCodecJson(definition.state) as never);
    const decoders = new Map(
      definition.events.map((event) => [
        event.tag,
        Schema.decodeUnknownExit(Schema.toCodecJson(event) as never),
      ]),
    );
    let state = definition.initial;
    const folded: Array<unknown> = [];
    let last = 0;
    let stopped = false;
    /** The rules already seen broken of this instance: each is said once, where it first was. */
    const seen = new Set<string>();
    const held = (seq: number) => {
      // What a schema does not allow is not a state a rule was written of.
      const written = encode(state as never);
      const read = Exit.isSuccess(written) ? fits(written.value as never) : written;
      if (Exit.isFailure(read)) {
        if (!seen.has("~state")) {
          seen.add("~state");
          breaks.push({
            kind: "state",
            instance: at,
            seq,
            said: `${at} is left in a state its schema does not allow after event ${seq}: ${shown(state)}`,
          });
        }
        return;
      }
      for (const [name, rule] of Object.entries(definition.invariants ?? {})) {
        if (seen.has(name)) continue;
        const kept = Result.try(() => rule(state as never));
        if (Result.isSuccess(kept) && kept.success === true) continue;
        seen.add(name);
        breaks.push({
          kind: "invariant",
          rule: `${instance.aggregate}.${name}`,
          instance: at,
          seq,
          said: Result.isSuccess(kept)
            ? `${instance.aggregate}.${name} does not hold of ${at} after event ${seq}: ${shown(state)}`
            : `${instance.aggregate}.${name} throws of ${at} after event ${seq}: ${shown(state)}`,
        });
      }
    };
    for (const [index, row] of instance.events.entries()) {
      events++;
      const seq = row.envelope.seq;
      if (seq <= last) {
        breaks.push({
          kind: "order",
          instance: at,
          seq,
          said: `${at} holds event ${seq} after event ${last}: its events are not in the order they were recorded`,
        });
        stopped = true;
        break;
      }
      last = seq;
      const tag = (row.event as { readonly _tag?: unknown } | null)?._tag;
      const decode = typeof tag === "string" ? decoders.get(tag) : undefined;
      const decoded = decode?.(row.event as never);
      const evolve = typeof tag === "string" ? definition.evolve[tag] : undefined;
      if (decoded === undefined || evolve === undefined || Exit.isFailure(decoded)) {
        breaks.push({
          kind: "event",
          instance: at,
          seq,
          said:
            decoded === undefined || evolve === undefined
              ? `${at} holds event ${seq}, ${shown(tag)}, which ${instance.aggregate} does not declare`
              : `${at} holds event ${seq}, which the schema of ${String(tag)} does not read: ${shown(row.event)}`,
        });
        // What comes after is folded from a state nobody knows.
        stopped = true;
        break;
      }
      const next = Result.try(() =>
        (evolve as (...args: ReadonlyArray<unknown>) => unknown)(
          state,
          decoded.value,
          decodeEnvelope(row.envelope),
        ),
      );
      if (Result.isFailure(next)) {
        breaks.push({
          kind: "event",
          instance: at,
          seq,
          said: `${at}: \`evolve\` throws on event ${seq}, ${String(tag)}, from ${shown(state)}`,
        });
        stopped = true;
        break;
      }
      state = next.success;
      folded.push(decoded.value);
      // A rule is said of where a command leaves an instance, and not of between two
      // events one command recorded: it is held to where each command's events end.
      const following = instance.events[index + 1];
      if (following === undefined || following.envelope.commandId !== row.envelope.commandId) {
        commands++;
        held(seq);
      }
    }
    if (!stopped) world[instance.aggregate]!.push({ id: instance.id, state, events: folded });
  }

  // The model's own rules, of everything recorded: held to once, of how it all stands now.
  const whole = recorded.length > 0 && breaks.every((found) => found.kind !== "event");
  /** The rules that read something recorded events do not say: a view, or what a projection was given. */
  const unread: Array<string> = [];
  if (whole) {
    for (const [name, rule] of Object.entries(model.invariants)) {
      let other: string | undefined;
      // A rule is given the model's views and projections beside its instances. Those are
      // built by the platform and are not what was recorded: a rule that reads one is not held.
      const given = new Proxy(world, {
        get: (target, key) => {
          if (typeof key === "string" && !(key in target)) other ??= key;
          return (target as Record<string | symbol, unknown>)[key];
        },
      });
      const kept = Result.try(() => (rule as (world: unknown) => boolean)(given));
      if (other !== undefined) {
        unread.push(`${model.modelName}.${name}, which reads ${other}`);
        continue;
      }
      if (Result.isSuccess(kept) && kept.success === true) continue;
      breaks.push({
        kind: "model",
        rule: `${model.modelName}.${name}`,
        said: Result.isSuccess(kept)
          ? `${model.modelName}.${name} does not hold of what was recorded`
          : `${model.modelName}.${name} throws of what was recorded`,
      });
    }
    for (const [name, relation] of Object.entries(model.relations) as ReadonlyArray<
      [string, Relation.Any]
    >) {
      const names = Object.keys(relation.over);
      // Every choice of one instance for each name, two names of one aggregate being two instances.
      const choose = (
        picked: Record<string, { readonly id: string; readonly state: unknown }>,
        rest: ReadonlyArray<string>,
      ): boolean => {
        const [first, ...others] = rest;
        if (first === undefined) {
          const kept = Result.try(() => (relation.holds as (on: unknown) => boolean)(picked));
          if (Result.isSuccess(kept) && kept.success === true) return true;
          breaks.push({
            kind: "relation",
            rule: `${model.modelName}.${name}`,
            said: `${model.modelName}.${name} does not hold of ${names
              .map((each) => `${relation.over[each]!.aggregateName}/${picked[each]!.id}`)
              .join(" and ")}`,
          });
          return false;
        }
        const of = relation.over[first]!.aggregateName;
        for (const instance of world[of] ?? []) {
          const taken = Object.entries(picked).some(
            ([other, chosen]) =>
              relation.over[other]!.aggregateName === of && chosen.id === instance.id,
          );
          if (taken) continue;
          if (!choose({ ...picked, [first]: instance }, others)) return false;
        }
        return true;
      };
      choose({}, names);
    }
  }

  const left: Array<string> = [];
  if (transitions)
    left.push(
      "what an aggregate says of each change (`transitions`): a rule of one is given the command, and what was recorded holds only its events",
    );
  if (Object.keys(model.eventually).length > 0)
    left.push(
      "what holds in the end (`eventually`): what was recorded does not say whether anything is still to react",
    );
  for (const rule of unread)
    left.push(
      `${rule}: a view or a projection is built by the platform, and is not what the instances recorded`,
    );
  if (Object.keys(model.invariants).length > unread.length)
    left.push(
      "a rule of the model between two commands: it is held to how everything recorded stands now, since instances are recorded apart and nothing says which of two came first",
    );
  if (!whole && recorded.length > 0)
    left.push(
      "the model's own rules and relations: an instance holds an event that was not read, so what it comes to is not known",
    );
  const report: Report = {
    model: model.modelName,
    instances: recorded.length,
    events,
    commands,
    breaks,
    left,
  };
  return report;
});

/** A report as text. */
export const render = (report: Report): string => {
  const count = (n: number, of: string) =>
    `${n.toLocaleString("en-US")} ${of}${n === 1 ? "" : "s"}`;
  const out = [
    `${report.model}: ${count(report.events, "event")} of ${count(report.instances, "instance")}, recorded by ${count(report.commands, "command")}`,
    "",
  ];
  if (report.breaks.length === 0)
    out.push(
      "  ✓ every event is one the model declares, and every rule held where each command ended",
    );
  for (const found of report.breaks) out.push(`  ✗ ${found.said}`);
  if (report.left.length > 0) {
    out.push("", "Not held to what was recorded");
    for (const what of report.left) out.push(`  - ${what}`);
  }
  return out.join("\n");
};

import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { loose, probe, Story } from "../../Story.ts";

// What the engine reports, held against the code as it runs: the sequence it says breaks a
// rule, or reaches what the model says can happen, is sent to the real model in memory, and
// the rule is called as the JavaScript it is on what the instances then hold. Nothing of
// the engine is in the run.

interface Rules {
  readonly [name: string]: (given: never) => boolean;
}
interface AnAggregate {
  readonly aggregateName: string;
  readonly definition: { readonly invariants?: Rules; readonly state: Schema.Top };
}
interface ACommand {
  readonly tag: string;
  new (input: unknown): { readonly _tag: string };
}
interface AModel {
  readonly modelName: string;
  readonly aggregates: ReadonlyArray<AnAggregate>;
  readonly commands: ReadonlyArray<ACommand>;
  readonly views: ReadonlyArray<unknown>;
  readonly invariants: Rules;
  readonly sometimes: Rules;
}

/** A value a report wrote, as it was: the numbers JSON has no way to write are named. */
const revived = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(revived);
  if (value !== null && typeof value === "object") {
    const fields = Object.entries(value);
    if (fields.length === 1 && fields[0]![0] === "$number") return Number(fields[0]![1]);
    return Object.fromEntries(fields.map(([name, held]) => [name, revived(held)]));
  }
  return value;
};

/** How a sequence the engine reports ends when the real model is sent the same. */
export type Sent =
  | { readonly _tag: "Broken" }
  | { readonly _tag: "Held" }
  | { readonly _tag: "Reached" }
  | { readonly _tag: "Unreached" }
  /** The sequence has a step a real run is not driven to: time passing, a delivery twice. */
  | { readonly _tag: "NotSent"; readonly why: string };

/** One step of a trace: a command a caller sends, or one thing that reacts. */
const stepOf = (
  line: string,
):
  | { readonly command: string; readonly input: unknown; readonly as?: unknown }
  | "reaction"
  | undefined => {
  const text = line.trim();
  // One thing that reacts, by its name alone: one handled again, or run late, is a way
  // delivery goes wrong that a real run is not driven to.
  if (/^↳ [A-Za-z_]\w*$/.test(text)) return "reaction";
  const found = /^([A-Za-z_]\w*) (\{.*?\})(?: as (\{.*\}))?$/.exec(text);
  if (!found) return undefined;
  // The numbers JSON has no way to write are written bare in a trace.
  const parse = (json: string): unknown =>
    revived(JSON.parse(json.replace(/:(NaN|-?Infinity)([,}\]])/g, ':{"$number":"$1"}$2')));
  try {
    return {
      command: found[1]!,
      input: parse(found[2]!),
      ...(found[3] === undefined ? {} : { as: parse(found[3]) }),
    };
  } catch {
    return undefined;
  }
};

/**
 * Send the real model the sequence the engine says breaks a rule, or reaches what the model
 * says can happen: each command as it is written, and one thing that reacts for each
 * reaction the sequence names. The rule is then called on what the instances really hold.
 */
export const send = (
  model: unknown,
  rule: { readonly name: string; readonly kind: string },
  trace: ReadonlyArray<string>,
  options: {
    /** What the model's policies, sagas and the rest are built with. */
    readonly layer?: Layer.Any | undefined;
    /** The request context a step's `as` is given as, where the model reads one. */
    readonly context?: unknown;
    /**
     * Whether each command a reaction sends is a turn of its own. The engine stops a reaction
     * before each command it sends where something lands between, and runs it whole where
     * nothing does: a sequence is a real one if the model follows it either way.
     */
    readonly apart: boolean;
  },
): Effect.Effect<Sent> =>
  Effect.suspend(() => {
    const { layer, context, apart } = options;
    const given = model as AModel;
    const steps = trace.map(stepOf);
    const unknown = trace.find((_, at) => steps[at] === undefined);
    if (unknown !== undefined)
      return Effect.succeed<Sent>({
        _tag: "NotSent",
        why: `a step that is no command: ${unknown.trim()}`,
      });
    const aggregate = given.aggregates.find((one) => rule.name.startsWith(`${one.aggregateName}.`));
    const own =
      aggregate?.definition.invariants?.[rule.name.slice(aggregate.aggregateName.length + 1)];
    const whole = given.invariants[rule.name] ?? given.sometimes[rule.name];
    if (rule.kind === "aggregate" ? own === undefined : whole === undefined) {
      return Effect.succeed<Sent>({
        _tag: "NotSent",
        why: `a rule that is not one of a state or of the model: ${rule.kind}`,
      });
    }
    if (rule.kind !== "aggregate" && given.views.length > 0) {
      return Effect.succeed<Sent>({
        _tag: "NotSent",
        why: "a rule of a model with views, which a real run does not hand it",
      });
    }
    const story = Story.make(
      given as never,
      { ...(layer ? { layer } : {}), ...(apart ? { apart: true } : {}) } as never,
    ) as (...steps: ReadonlyArray<unknown>) => Effect.Effect<void, Error>;
    const read = new Map(
      given.aggregates.map((one) => [
        one.aggregateName,
        Schema.decodeUnknownEffect(Schema.toCodecJson(one.definition.state as never) as never) as (
          held: unknown,
        ) => Effect.Effect<unknown, unknown>,
      ]),
    );
    let broke = false;
    let reached = false;
    let failed: string | undefined;
    return Effect.exit(
      story(
        loose,
        probe(({ internals, control, committed }) =>
          Effect.gen(function* () {
            broke = false;
            reached = false;
            const look = (settled: boolean) =>
              Effect.gen(function* () {
                const world: Record<string, Array<unknown>> = {};
                for (const one of given.aggregates) world[one.aggregateName] = [];
                for (const { aggregate: of, id } of committed()) {
                  const store = internals.aggregates.get(of)!;
                  const state = yield* read.get(of)!((yield* store.state(id)).state);
                  const events = store.events ? yield* store.events(id) : [];
                  world[of]?.push({ id, state, events: events.map((each) => each.event) });
                  if (own && of === aggregate?.aggregateName && own(state as never) === false)
                    broke = true;
                }
                if (settled && whole) {
                  const held = whole(world as never);
                  if (rule.kind === "sometimes" ? held : !held) {
                    if (rule.kind === "sometimes") reached = true;
                    else broke = true;
                  }
                }
              });
            let at = 0;
            for (const step of steps) {
              if (step === "reaction") {
                yield* control.step;
              } else if (step) {
                const found = given.commands.find((command) => command.name === step.command);
                if (!found) {
                  failed = `a command that is none of the model's: ${step.command}`;
                  return;
                }
                const { _tag: _, ...input } = step.input as Record<string, unknown>;
                const made = new found(input);
                let sending: Effect.Effect<unknown, unknown, never> = internals.commands
                  .get(made._tag)!
                  .send(made as never, { commandId: `replay:${at++}` }) as never;
                if (step.as !== undefined && context !== undefined) {
                  sending = Effect.provideService(
                    sending,
                    context as never,
                    step.as as never,
                  ) as never;
                }
                yield* Effect.ignore(sending);
              }
              yield* look(false);
            }
            // A model's own rule is said of where nothing is left to react: that is where the
            // sequence the engine reports ends.
            const quiet = (yield* control.idle) && !(yield* control.step);
            yield* look(quiet);
            if (!quiet) {
              for (let round = 0; round < 16; round++) {
                yield* control.drain;
                if ((yield* control.idle) && !(yield* control.step)) break;
              }
              yield* look(true);
            }
          }).pipe(Effect.mapError(String)),
        ),
      ) as Effect.Effect<void, Error, never>,
    ).pipe(
      Effect.map((exit): Sent => {
        if (failed !== undefined) return { _tag: "NotSent", why: failed };
        if (
          exit._tag === "Failure" &&
          !String(exit.cause).includes("committed events no step asserts")
        ) {
          return { _tag: "NotSent", why: String(exit.cause).slice(0, 160) };
        }
        if (rule.kind === "sometimes") return { _tag: reached ? "Reached" : "Unreached" };
        return { _tag: broke ? "Broken" : "Held" };
      }),
    );
  });

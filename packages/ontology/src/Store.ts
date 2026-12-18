/**
 * Where an ontology's facts are kept and its expressions answered. A store
 * is a Layer, so the database behind it can change without anything else
 * changing.
 *
 * A store's own reads apply no `readable` rule: they are for what acts as
 * the system. What acts for someone reads through `Ontology.members` and
 * its siblings.
 *
 * @module
 */
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { evaluate, type Evaluation, type Violation } from "./Evaluate.ts";
import {
  type ClassExpression,
  keyOf,
  type NamedClass,
  type NamedProperty,
  type PropertyExpression,
  termOf,
} from "./Expression.ts";
import type { Ontology, StoreKey } from "./Vocabulary.ts";

/** The store could not be reached, or refused a call. */
export class StoreError extends Data.TaggedError("StoreError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * The expression describes individuals without naming any, so its members
 * cannot be listed: a datatype or a complement on its own. Intersect it
 * with a class that can be.
 */
export class NotListable extends Schema.TaggedError<NotListable>()("NotListable", {}) {}

/** One write to a store: a pair stated or taken back, or an individual said to be of a class or not. */
export type Change =
  | {
      readonly _tag: "Assert";
      readonly property: NamedProperty<string, any, any>;
      readonly subject: unknown;
      readonly value: unknown;
    }
  | {
      readonly _tag: "Retract";
      readonly property: NamedProperty<string, any, any>;
      readonly subject: unknown;
      /** Left out, every pair of the subject is taken back. */
      readonly value?: unknown;
    }
  | {
      readonly _tag: "Declare";
      readonly class: NamedClass<string, any>;
      readonly individual: unknown;
    }
  | {
      readonly _tag: "Undeclare";
      readonly class: NamedClass<string, any>;
      readonly individual: unknown;
    };

/** An ontology's facts, and the answers its expressions have over them. */
export interface Store {
  /**
   * Make many writes, with the outcome of making them one after another in
   * the order given. A store sends them together where its database can
   * take them so: a SQL store writes each table's rows in one statement,
   * inside one transaction.
   *
   * **Example:** An account's opening, as one write
   * ```typescript
   * yield* store.apply([
   *   { _tag: "Assert", property: HeldBy, subject: accountId, value: customerId },
   *   { _tag: "Assert", property: Balance, subject: accountId, value: 0 },
   * ]);
   * ```
   */
  readonly apply: (changes: ReadonlyArray<Change>) => Effect.Effect<void, StoreError>;
  /**
   * State a pair of a property. For a functional property it replaces the
   * subject's value; otherwise it adds one.
   */
  readonly assert: (
    property: NamedProperty<string, any, any>,
    subject: unknown,
    value: unknown,
  ) => Effect.Effect<void, StoreError>;
  /** Take back one pair of a property, or every pair of the subject when `value` is left out. */
  readonly retract: (
    property: NamedProperty<string, any, any>,
    subject: unknown,
    value?: unknown,
  ) => Effect.Effect<void, StoreError>;
  /** State that an individual is of a named class. */
  readonly declare: (
    cls: NamedClass<string, any>,
    individual: unknown,
  ) => Effect.Effect<void, StoreError>;
  /** Take back that an individual is of a named class. */
  readonly undeclare: (
    cls: NamedClass<string, any>,
    individual: unknown,
  ) => Effect.Effect<void, StoreError>;
  /** The individuals of a class. */
  readonly members: (
    expression: ClassExpression,
  ) => Effect.Effect<ReadonlyArray<unknown>, StoreError | NotListable>;
  /** Whether an individual, or a data value, is of a class. */
  readonly has: (
    expression: ClassExpression,
    individual: unknown,
  ) => Effect.Effect<boolean, StoreError>;
  /**
   * Whether an individual is of each of several classes, in one read: an
   * answer a class, in the order given.
   *
   * **Example:** What an account is, in one read
   * ```typescript
   * const [overdrawn, frozen] = yield* store.hasEach([Overdrawn, Frozen], accountId);
   * ```
   */
  readonly hasEach: (
    expressions: ReadonlyArray<ClassExpression>,
    individual: unknown,
  ) => Effect.Effect<ReadonlyArray<boolean>, StoreError>;
  /** A subject's values of a property. */
  readonly values: (
    property: PropertyExpression,
    subject: unknown,
  ) => Effect.Effect<ReadonlyArray<unknown>, StoreError>;
  /**
   * Many subjects' values of a property, in one read: a pair for each value
   * a subject has. A subject with no value has no pair.
   *
   * **Example:** The balance of every account on a page
   * ```typescript
   * const balances = new Map(yield* store.pairs(Balance, accountIds));
   * ```
   */
  readonly pairs: (
    property: PropertyExpression,
    subjects: ReadonlyArray<unknown>,
  ) => Effect.Effect<ReadonlyArray<readonly [subject: unknown, value: unknown]>, StoreError>;
  /** The subjects with a value of a property. */
  readonly subjects: (
    property: PropertyExpression,
    value: unknown,
  ) => Effect.Effect<ReadonlyArray<unknown>, StoreError>;
  /** Every rule of the ontology the facts break. */
  readonly violations: Effect.Effect<ReadonlyArray<Violation>, StoreError>;
}

/**
 * Make each write on its own, in order: how a store with no way to send
 * them together applies many.
 *
 * @internal
 */
export const oneByOne = (
  store: Pick<Store, "assert" | "retract" | "declare" | "undeclare">,
  changes: ReadonlyArray<Change>,
): Effect.Effect<void, StoreError> =>
  Effect.forEach(
    changes,
    (change) => {
      switch (change._tag) {
        case "Assert":
          return store.assert(change.property, change.subject, change.value);
        case "Retract":
          return store.retract(change.property, change.subject, change.value);
        case "Declare":
          return store.declare(change.class, change.individual);
        case "Undeclare":
          return store.undeclare(change.class, change.individual);
      }
    },
    { discard: true },
  );

/**
 * A store that reads every term it is handed through `termOf`, so a class
 * declared from a term is the term.
 *
 * @internal
 */
export const ofTerms = (
  store: Omit<Store, "apply" | "hasEach" | "pairs"> &
    Partial<Pick<Store, "apply" | "hasEach" | "pairs">>,
): Store => ({
  hasEach: (expressions, individual) => {
    const terms = expressions.map((expression) => termOf(expression));
    return store.hasEach !== undefined
      ? store.hasEach(terms, individual)
      : Effect.forEach(terms, (term) => store.has(term, individual));
  },
  pairs: (given, subjects) => {
    const property = termOf(given);
    return store.pairs !== undefined
      ? store.pairs(property, subjects)
      : Effect.map(
          Effect.forEach(subjects, (subject) =>
            Effect.map(store.values(property, subject), (values) =>
              values.map((value) => [subject, value] as const),
            ),
          ),
          (found) => found.flat(),
        );
  },
  apply: (changes) => {
    const terms = changes.map((change): Change =>
      change._tag === "Assert" || change._tag === "Retract"
        ? { ...change, property: termOf(change.property) }
        : { ...change, class: termOf(change.class) },
    );
    return store.apply !== undefined ? store.apply(terms) : oneByOne(store, terms);
  },
  assert: (property, subject, value) => store.assert(termOf(property), subject, value),
  retract: (property, subject, value) => store.retract(termOf(property), subject, value),
  declare: (cls, individual) => store.declare(termOf(cls), individual),
  undeclare: (cls, individual) => store.undeclare(termOf(cls), individual),
  members: (expression) => store.members(termOf(expression)),
  has: (expression, individual) => store.has(termOf(expression), individual),
  values: (property, subject) => store.values(termOf(property), subject),
  subjects: (property, value) => store.subjects(termOf(property), value),
  violations: store.violations,
});

/**
 * A store that keeps an ontology's facts in memory and evaluates every
 * expression over them. It is the reference a database-backed store must
 * agree with, and what tests run on. Its facts are gone when its Layer is.
 *
 * **Example:** Provide an ontology's store
 * ```typescript
 * program.pipe(Effect.provide(Ontology.MemoryStore(BankOntology)));
 * ```
 *
 * @layer
 * @provides Ontology.Store
 */
export const MemoryStore = <Name extends string>(
  ontology: Ontology<Name, any>,
): Layer.Layer<StoreKey<Name>> =>
  Layer.sync(ontology.Store, (): Store => {
    const pairs = new Map<string, Map<string, Map<string, readonly [unknown, unknown]>>>();
    const individuals = new Map<string, Map<string, unknown>>();
    // The answers over the facts as they are now, dropped on every write.
    let current: Evaluation | undefined;
    const evaluation = (): Evaluation =>
      (current ??= evaluate(ontology, {
        pairs: (property) =>
          [...(pairs.get(property)?.values() ?? [])].flatMap((values) => [...values.values()]),
        individuals: (cls) => individuals.get(cls)?.values() ?? [],
      }));
    const write = (change: () => void) =>
      Effect.sync(() => {
        change();
        current = undefined;
      });
    const of = <V>(map: Map<string, Map<string, V>>, key: string): Map<string, V> => {
      let found = map.get(key);
      if (!found) map.set(key, (found = new Map()));
      return found;
    };
    const stated = (
      property: NamedProperty<string, any, any>,
      subject: unknown,
      value: unknown,
    ) => {
      const values = of(of(pairs, property.name), keyOf(subject));
      if (property.characteristics.includes("Functional")) values.clear();
      values.set(keyOf(value), [subject, value]);
    };
    const taken = (property: NamedProperty<string, any, any>, subject: unknown, value: unknown) => {
      const subjects = pairs.get(property.name);
      if (value === undefined) subjects?.delete(keyOf(subject));
      else subjects?.get(keyOf(subject))?.delete(keyOf(value));
    };
    return ofTerms({
      assert: (property, subject, value) => write(() => stated(property, subject, value)),
      retract: (property, subject, value) => write(() => taken(property, subject, value)),
      declare: (cls, individual) =>
        write(() => void of(individuals, cls.name).set(keyOf(individual), individual)),
      undeclare: (cls, individual) =>
        write(() => void individuals.get(cls.name)?.delete(keyOf(individual))),
      members: (expression) =>
        Effect.suspend(() => {
          const members = evaluation().members(expression);
          return members === undefined
            ? Effect.fail(NotListable.make({}))
            : Effect.succeed(members);
        }),
      apply: (changes) =>
        write(() => {
          for (const change of changes) {
            switch (change._tag) {
              case "Assert":
                stated(change.property, change.subject, change.value);
                break;
              case "Retract":
                taken(change.property, change.subject, change.value);
                break;
              case "Declare":
                of(individuals, change.class.name).set(keyOf(change.individual), change.individual);
                break;
              case "Undeclare":
                individuals.get(change.class.name)?.delete(keyOf(change.individual));
            }
          }
        }),
      has: (expression, individual) => Effect.sync(() => evaluation().has(expression, individual)),
      hasEach: (expressions, individual) =>
        Effect.sync(() => {
          const answers = evaluation();
          return expressions.map((expression) => answers.has(expression, individual));
        }),
      pairs: (property, subjects) =>
        Effect.sync(() => {
          const answers = evaluation();
          return subjects.flatMap((subject) =>
            answers.values(property, subject).map((value) => [subject, value] as const),
          );
        }),
      values: (property, subject) => Effect.sync(() => evaluation().values(property, subject)),
      subjects: (property, value) => Effect.sync(() => evaluation().subjects(property, value)),
      violations: Effect.sync(() => evaluation().violations()),
    });
  });

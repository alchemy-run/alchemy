/**
 * Reads of an ontology on behalf of whoever is calling: each applies the
 * ontology's `readable` rules, so a caller sees the individuals they may
 * read and no others. A kind of thing with no rule is read by nobody.
 *
 * A class's definition is evaluated over every fact; the rules decide which
 * of its individuals are returned. A class means the same to every caller.
 *
 * @module
 */
import * as Effect from "effect/Effect";
import { dual } from "effect/Function";
import * as Schema from "effect/Schema";
import { and, oneOf, or, some, value as hasValue } from "./Class.ts";
import { kindsOf } from "./Evaluate.ts";
import {
  type ClassExpression,
  type ClassInput,
  domainOf,
  type IndividualOf,
  isDataProperty,
  keyOf,
  type PropertyExpression,
  rangeOf,
  termOf,
  toClass,
} from "./Expression.ts";
import { inverse } from "./Property.ts";
import type { NotListable, StoreError } from "./Store.ts";
import type { Ontology, StoreKey } from "./Vocabulary.ts";

/**
 * The caller may not read this: the individual is outside what the kind's
 * `readable` rule gives them, or the kind has no rule.
 */
export class NotReadable extends Schema.TaggedError<NotReadable>()("NotReadable", {
  /** The kind of thing that was asked for. */
  kind: Schema.String,
}) {}

/** What the caller may read of an expression's kinds, as one class expression. */
const readableOf = Effect.fn(function* <R>(
  ontology: Ontology<string, R>,
  expression: ClassExpression,
) {
  const kinds = kindsOf(ontology, expression);
  if (kinds.length === 0) return yield* NotReadable.make({ kind: "an expression of no kind" });
  const allowed: Array<ClassExpression> = [];
  for (const kind of kinds) {
    const rule = ontology.readable.get(kind.name);
    if (rule === undefined) return yield* NotReadable.make({ kind: kind.name });
    allowed.push(and(kind, toClass(yield* rule.rule)));
  }
  return allowed.reduce((all, one) => or(all, one));
});

/**
 * The individuals of a class the caller may read.
 *
 * **Example:** The overdrawn accounts of whoever is calling
 * ```typescript
 * const accounts = yield* Ontology.members(Overdrawn, BankOntology);
 * ```
 */
export const members: {
  <Name extends string, R>(
    ontology: Ontology<Name, R>,
  ): <C extends ClassInput<any>>(
    self: C,
  ) => Effect.Effect<
    ReadonlyArray<IndividualOf<C>>,
    NotReadable | NotListable | StoreError,
    StoreKey<Name> | R
  >;
  <C extends ClassInput<any>, Name extends string, R>(
    self: C,
    ontology: Ontology<Name, R>,
  ): Effect.Effect<
    ReadonlyArray<IndividualOf<C>>,
    NotReadable | NotListable | StoreError,
    StoreKey<Name> | R
  >;
} = dual(
  2,
  Effect.fn(function* <R>(self: ClassInput, ontology: Ontology<string, R>) {
    const store = yield* ontology.Store;
    const expression = toClass(self);
    return yield* store.members(and(expression, yield* readableOf(ontology, expression)));
  }),
);

/**
 * Whether an individual is of a class. Fails with `NotReadable` when the
 * caller may not read the individual, so "not yours" is never taken for "no".
 */
export const has: {
  <C extends ClassInput<any>, Name extends string, R>(
    individual: IndividualOf<C>,
    ontology: Ontology<Name, R>,
  ): (self: C) => Effect.Effect<boolean, NotReadable | StoreError, StoreKey<Name> | R>;
  <C extends ClassInput<any>, Name extends string, R>(
    self: C,
    individual: IndividualOf<C>,
    ontology: Ontology<Name, R>,
  ): Effect.Effect<boolean, NotReadable | StoreError, StoreKey<Name> | R>;
} = dual(
  3,
  Effect.fn(function* <R>(self: ClassInput, individual: unknown, ontology: Ontology<string, R>) {
    const store = yield* ontology.Store;
    const expression = toClass(self);
    const allowed = yield* readableOf(ontology, expression);
    // One read answers both: whether it is of the class, and whether it may be read at all.
    const [is, readable] = yield* store.hasEach([and(expression, allowed), allowed], individual);
    if (is !== true && readable !== true) return yield* notReadable(ontology, expression);
    return is === true;
  }),
);

const notReadable = <R>(ontology: Ontology<string, R>, expression: ClassExpression) =>
  NotReadable.make({
    kind: kindsOf(ontology, expression)
      .map((kind) => kind.name)
      .join(" or "),
  });

/** Fails with `NotReadable` unless the individual is among what the caller may read. */
const readableAs = Effect.fn(function* <R>(
  ontology: Ontology<string, R>,
  expression: ClassExpression,
  allowed: ClassExpression,
  individual: unknown,
) {
  const store = yield* ontology.Store;
  if (!(yield* store.has(allowed, individual))) return yield* notReadable(ontology, expression);
});

/**
 * A subject's values of a property. The caller must be allowed to read the
 * subject; values that are individuals are left out unless they may be
 * read too.
 */
export const values: {
  <D, Name extends string, R>(
    subject: D,
    ontology: Ontology<Name, R>,
  ): <Rng>(
    self: PropertyExpression<D, Rng>,
  ) => Effect.Effect<ReadonlyArray<Rng>, NotReadable | StoreError, StoreKey<Name> | R>;
  <D, Rng, Name extends string, R>(
    self: PropertyExpression<D, Rng>,
    subject: NoInfer<D>,
    ontology: Ontology<Name, R>,
  ): Effect.Effect<ReadonlyArray<Rng>, NotReadable | StoreError, StoreKey<Name> | R>;
} = dual(
  3,
  Effect.fn(function* <R>(
    given: PropertyExpression,
    subject: unknown,
    ontology: Ontology<string, R>,
  ) {
    const self = termOf(given);
    const store = yield* ontology.Store;
    const domain = domainOf(self);
    const mayReadSubject = yield* readableOf(ontology, domain);
    if (isDataProperty(self)) {
      // Data values are not individuals: only the subject is asked about, alongside the read.
      const [found] = yield* Effect.all(
        [store.values(self, subject), readableAs(ontology, domain, mayReadSubject, subject)],
        { concurrency: 2 },
      );
      return found;
    }
    const range = rangeOf(self);
    const allowed = yield* readableOf(ontology, range);
    // One read: the values the caller may read, of this subject if they may read it.
    const ofSubject = some(inverse(self), and(oneOf(subject), mayReadSubject));
    const listed = yield* store
      .members(and(ofSubject, allowed))
      .pipe(Effect.catchTag("NotListable", () => Effect.succeed(undefined)));
    if (listed !== undefined && listed.length > 0) return listed;
    // Nothing came back: the subject has none the caller may read, or is not theirs to read.
    yield* readableAs(ontology, domain, mayReadSubject, subject);
    if (listed !== undefined) return listed;
    const found = yield* store.values(self, subject);
    return yield* Effect.filter(found, (value) => store.has(allowed, value));
  }),
);

/**
 * Many subjects' values of a property, in a few reads however many
 * subjects there are: a pair for each value a subject has. A subject the
 * caller may not read has no pair, and nor does a value that is an
 * individual they may not read: unlike `values`, nothing fails.
 *
 * **Example:** The balance of every account on a page
 * ```typescript
 * const balances = new Map(yield* Ontology.pairs(Balance, accountIds, BankOntology));
 * ```
 */
export const pairs: {
  <D, Name extends string, R>(
    subjects: ReadonlyArray<D>,
    ontology: Ontology<Name, R>,
  ): <Rng>(
    self: PropertyExpression<D, Rng>,
  ) => Effect.Effect<
    ReadonlyArray<readonly [subject: D, value: Rng]>,
    NotReadable | StoreError,
    StoreKey<Name> | R
  >;
  <D, Rng, Name extends string, R>(
    self: PropertyExpression<D, Rng>,
    subjects: ReadonlyArray<NoInfer<D>>,
    ontology: Ontology<Name, R>,
  ): Effect.Effect<
    ReadonlyArray<readonly [subject: D, value: Rng]>,
    NotReadable | StoreError,
    StoreKey<Name> | R
  >;
} = dual(
  3,
  Effect.fn(function* <R>(
    given: PropertyExpression,
    subjects: ReadonlyArray<unknown>,
    ontology: Ontology<string, R>,
  ) {
    const self = termOf(given);
    const store = yield* ontology.Store;
    const mayReadSubject = yield* readableOf(ontology, domainOf(self));
    const mayReadValue = isDataProperty(self)
      ? undefined
      : yield* readableOf(ontology, rangeOf(self));
    const found = yield* store.pairs(self, subjects);
    if (found.length === 0) return found;
    /** Which of some individuals the caller may read, by key: one read for all of them. */
    const readable = Effect.fn(function* (
      individuals: ReadonlyArray<unknown>,
      allowed: ClassExpression,
    ) {
      const distinct = [...new Map(individuals.map((one) => [keyOf(one), one])).values()];
      const listed = yield* store
        .members(and(oneOf(...distinct), allowed))
        .pipe(
          Effect.catchTag("NotListable", () =>
            Effect.filter(distinct, (one) => store.has(allowed, one)),
          ),
        );
      return new Set(listed.map(keyOf));
    });
    const ofSubjects = yield* readable(
      found.map(([subject]) => subject),
      mayReadSubject,
    );
    const mine = found.filter(([subject]) => ofSubjects.has(keyOf(subject)));
    if (mayReadValue === undefined || mine.length === 0) return mine;
    const ofValues = yield* readable(
      mine.map(([, value]) => value),
      mayReadValue,
    );
    return mine.filter(([, value]) => ofValues.has(keyOf(value)));
  }),
);

/**
 * The subjects with a value of a property, among those the caller may read.
 * Fails with `NotReadable` when the value is an individual the caller may
 * not read, so nothing is learnt of it from who is related to it.
 */
export const subjects: {
  <Rng, Name extends string, R>(
    value: Rng,
    ontology: Ontology<Name, R>,
  ): <D>(
    self: PropertyExpression<D, Rng>,
  ) => Effect.Effect<ReadonlyArray<D>, NotReadable | StoreError, StoreKey<Name> | R>;
  <D, Rng, Name extends string, R>(
    self: PropertyExpression<D, Rng>,
    value: NoInfer<Rng>,
    ontology: Ontology<Name, R>,
  ): Effect.Effect<ReadonlyArray<D>, NotReadable | StoreError, StoreKey<Name> | R>;
} = dual(
  3,
  Effect.fn(function* <R>(
    given: PropertyExpression,
    value: unknown,
    ontology: Ontology<string, R>,
  ) {
    const self = termOf(given);
    const store = yield* ontology.Store;
    const allowed = yield* readableOf(ontology, domainOf(self));
    const fallback = Effect.flatMap(store.subjects(self, value), (found) =>
      Effect.filter(found, (subject) => store.has(allowed, subject)),
    );
    if (isDataProperty(self)) {
      // The rule is part of the one read, so the store never lists what is then left out.
      return yield* store
        .members(and(hasValue(self, value), allowed))
        .pipe(Effect.catchTag("NotListable", () => fallback));
    }
    const range = rangeOf(self);
    const mayReadValue = yield* readableOf(ontology, range);
    // One read: the subjects the caller may read, with this value if they may read it.
    const withValue = some(self, and(oneOf(value), mayReadValue));
    const listed = yield* store
      .members(and(withValue, allowed))
      .pipe(Effect.catchTag("NotListable", () => Effect.succeed(undefined)));
    if (listed !== undefined && listed.length > 0) return listed;
    // Nothing came back: nothing the caller may read has it, or it is not theirs to read.
    yield* readableAs(ontology, range, mayReadValue, value);
    return listed ?? (yield* fallback);
  }),
);

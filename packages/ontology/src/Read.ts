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
import { and, oneOf, or, value as hasValue } from "./Class.ts";
import { kindsOf } from "./Evaluate.ts";
import {
  type ClassExpression,
  type ClassInput,
  domainOf,
  type IndividualOf,
  isDataProperty,
  type PropertyExpression,
  rangeOf,
  termOf,
  toClass,
} from "./Expression.ts";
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
    yield* mayRead(ontology, expression, individual);
    return yield* store.has(expression, individual);
  }),
);

const mayRead = Effect.fn(function* <R>(
  ontology: Ontology<string, R>,
  expression: ClassExpression,
  individual: unknown,
) {
  const store = yield* ontology.Store;
  const allowed = yield* readableOf(ontology, expression);
  if (!(yield* store.has(allowed, individual))) {
    return yield* NotReadable.make({
      kind: kindsOf(ontology, expression)
        .map((kind) => kind.name)
        .join(" or "),
    });
  }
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
    yield* mayRead(ontology, domainOf(self), subject);
    const found = yield* store.values(self, subject);
    if (isDataProperty(self)) return found;
    if (found.length === 0) return found;
    const allowed = yield* readableOf(ontology, rangeOf(self));
    // One read says which of the values may be read, however many there are.
    const readable = yield* store.members(and(oneOf(...found), allowed)).pipe(
      Effect.map((listed) => new Set(listed)),
      Effect.catchTag("NotListable", () =>
        Effect.map(
          Effect.filter(found, (value) => store.has(allowed, value)),
          (kept) => new Set(kept),
        ),
      ),
    );
    return found.filter((value) => readable.has(value));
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
    if (!isDataProperty(self)) yield* mayRead(ontology, rangeOf(self), value);
    const allowed = yield* readableOf(ontology, domainOf(self));
    // The rule is part of the one read, so the store never lists what is then left out.
    return yield* store
      .members(and(hasValue(self, value), allowed))
      .pipe(
        Effect.catchTag("NotListable", () =>
          Effect.flatMap(store.subjects(self, value), (found) =>
            Effect.filter(found, (subject) => store.has(allowed, subject)),
          ),
        ),
      );
  }),
);

/**
 * Property expressions, and the characteristics and axioms said of a named
 * property.
 *
 * @module
 */
import { dual } from "effect/Function";
import {
  type Annotations,
  type Characteristic,
  type ClassInput,
  type IndividualOf,
  type InverseOf,
  type NamedProperty,
  type PropertyChain,
  type PropertyExpression,
  propertyNode,
  termOf,
  toClass,
} from "./Expression.ts";

/**
 * A property with a name: from each individual of `domain` to individuals
 * of `range`, or to values of it when `range` is an Effect Schema.
 *
 * **Example:** An account is held by one customer
 * ```typescript
 * export class HeldBy extends Ontology.Property("HeldBy", Account, Customer).pipe(
 *   Ontology.functional,
 * ) {}
 * ```
 */
export const make = <const Name extends string, D extends ClassInput, R extends ClassInput>(
  name: Name,
  domain: D,
  range: R,
  annotations: Annotations = {},
): NamedProperty<Name, IndividualOf<D>, IndividualOf<R>> =>
  propertyNode<NamedProperty<Name, IndividualOf<D>, IndividualOf<R>>>({
    _tag: "Property",
    name,
    domain: toClass(domain as ClassInput<IndividualOf<D>>),
    range: toClass(range as ClassInput<IndividualOf<R>>),
    characteristics: [],
    subPropertyOf: [],
    superPropertyOf: [],
    inverseOf: [],
    sources: [],
    annotations,
  });

const characteristic =
  (added: Characteristic) =>
  <P extends NamedProperty<string, any, any>>(self: P): P => {
    const term = termOf(self);
    return term.characteristics.includes(added)
      ? term
      : (propertyNode<NamedProperty>({
          ...term,
          characteristics: [...term.characteristics, added],
        }) as P);
  };

/** Each individual has at most one value (OWL `FunctionalObjectProperty`). */
export const functional = characteristic("Functional");
/** Each value belongs to at most one individual (OWL `InverseFunctionalObjectProperty`). */
export const inverseFunctional = characteristic("InverseFunctional");
/** From a to b and from b to c means from a to c (OWL `TransitiveObjectProperty`). */
export const transitive = characteristic("Transitive");
/** From a to b means from b to a (OWL `SymmetricObjectProperty`). */
export const symmetric = characteristic("Symmetric");
/** From a to b means never from b to a (OWL `AsymmetricObjectProperty`). */
export const asymmetric = characteristic("Asymmetric");
/** No individual is related to itself (OWL `IrreflexiveObjectProperty`). */
export const irreflexive = characteristic("Irreflexive");

/** The property the other way round (OWL `ObjectInverseOf`, Manchester `inverse`). */
export const inverse = <D, R>(self: PropertyExpression<D, R>): PropertyExpression<R, D> =>
  self._tag === "InverseOf"
    ? (self.property as PropertyExpression<R, D>)
    : propertyNode<InverseOf<R, D>>({ _tag: "InverseOf", property: termOf(self) });

/**
 * One property followed by another (OWL `ObjectPropertyChain`): from a to c
 * when the first goes from a to some b and the second from b to c.
 */
export const compose: {
  <M, R>(
    that: PropertyExpression<M, R>,
  ): <D>(self: PropertyExpression<D, M>) => PropertyChain<D, R>;
  <D, M, R>(self: PropertyExpression<D, M>, that: PropertyExpression<M, R>): PropertyChain<D, R>;
} = dual(2, (self: PropertyExpression, that: PropertyExpression) =>
  propertyNode<PropertyChain>({
    _tag: "PropertyChain",
    properties: [self, that].flatMap((p) =>
      p._tag === "PropertyChain" ? p.properties : [termOf(p)],
    ),
  }),
);

const add = <P extends NamedProperty<string, any, any>>(
  self: P,
  key: "subPropertyOf" | "superPropertyOf" | "inverseOf",
  other: PropertyExpression<any, any>,
): P => {
  const term = termOf(self);
  return propertyNode<NamedProperty>({ ...term, [key]: [...term[key], termOf(other)] }) as P;
};

/** Every pair of the property is a pair of `other` (OWL `SubObjectPropertyOf`). */
export const subPropertyOf: {
  <D, R>(other: PropertyExpression<D, R>): <P extends NamedProperty<string, D, R>>(self: P) => P;
  <P extends NamedProperty<string, any, any>>(
    self: P,
    other: PropertyExpression<P["Domain"], P["Range"]>,
  ): P;
} = dual(2, (self: NamedProperty, other: PropertyExpression) => add(self, "subPropertyOf", other));

/**
 * Every pair of `other` is a pair of the property. With a chain as `other`,
 * the property is derived from it (OWL `SubObjectPropertyOf` of an
 * `ObjectPropertyChain`).
 */
export const superPropertyOf: {
  <D, R>(other: PropertyExpression<D, R>): <P extends NamedProperty<string, D, R>>(self: P) => P;
  <P extends NamedProperty<string, any, any>>(
    self: P,
    other: PropertyExpression<P["Domain"], P["Range"]>,
  ): P;
} = dual(2, (self: NamedProperty, other: PropertyExpression) =>
  add(self, "superPropertyOf", other),
);

/** The property is `other` the other way round (OWL `InverseObjectProperties`). */
export const inverseOf: {
  <D, R>(other: PropertyExpression<R, D>): <P extends NamedProperty<string, D, R>>(self: P) => P;
  <P extends NamedProperty<string, any, any>>(
    self: P,
    other: PropertyExpression<P["Range"], P["Domain"]>,
  ): P;
} = dual(2, (self: NamedProperty, other: PropertyExpression) => add(self, "inverseOf", other));

/** An event class of `@alchemy.run/domain`, read by its shape. */
export type EventLike = (abstract new (...args: any) => any) & { readonly tag: string };

/** A property's value is stated by an event. @internal */
export interface AssertedBy {
  readonly _tag: "AssertedBy";
  readonly event: EventLike;
  readonly value: (event: never) => unknown;
}

/** Refuses a value that is not of the property's range. */
type InRange<P extends NamedProperty<string, any, any>, V> = [Exclude<V, undefined>] extends [
  P["Range"],
]
  ? unknown
  : never;

/**
 * Say which event sets the property: when the event is recorded on an
 * aggregate instance, the instance has the value `value` returns, or no
 * value when it returns `undefined`. The event must be one of the aggregate
 * the property is a property of.
 *
 * **Example:** Opening an account says who holds it; closing it takes that back
 * ```typescript
 * export class HeldBy extends Ontology.Property("HeldBy", Account, Customer).pipe(
 *   Ontology.functional,
 *   Ontology.on(AccountOpened, (event) => event.customerId),
 *   Ontology.on(AccountClosed, () => undefined),
 * ) {}
 * ```
 */
export const on: {
  <E extends EventLike, V>(
    event: E,
    value: (event: InstanceType<E>) => V,
  ): <P extends NamedProperty<string, any, any>>(self: P & InRange<P, V>) => P;
  <P extends NamedProperty<string, any, any>, E extends EventLike, V>(
    self: P,
    event: E,
    value: ((event: InstanceType<E>) => V) & InRange<P, V>,
  ): P;
} = dual(
  3,
  (self: NamedProperty<string, any, any>, event: EventLike, value: (event: never) => unknown) =>
    withSource(self, { _tag: "AssertedBy", event, value } satisfies AssertedBy),
);

/** One value of a property is taken back by an event. @internal */
export interface RetractedBy {
  readonly _tag: "RetractedBy";
  readonly event: EventLike;
  readonly value: (event: never) => unknown;
}

/**
 * Say which event takes one value of the property back: when the event is
 * recorded on an aggregate instance, the instance no longer has the value
 * `value` returns, and keeps its others. Returning `undefined` takes
 * nothing back.
 *
 * `Ontology.on(Event, () => undefined)` takes every value back, which is
 * what a property with one value wants. Use `retractOn` for a property
 * with several.
 *
 * **Example:** An account's tags, added and removed one at a time
 * ```typescript
 * export class Tagged extends Ontology.Property("Tagged", Account, Schema.String).pipe(
 *   Ontology.on(TagAdded, (event) => event.tag),
 *   Ontology.retractOn(TagRemoved, (event) => event.tag),
 * ) {}
 * ```
 */
export const retractOn: {
  <E extends EventLike, V>(
    event: E,
    value: (event: InstanceType<E>) => V,
  ): <P extends NamedProperty<string, any, any>>(self: P & InRange<P, V>) => P;
  <P extends NamedProperty<string, any, any>, E extends EventLike, V>(
    self: P,
    event: E,
    value: ((event: InstanceType<E>) => V) & InRange<P, V>,
  ): P;
} = dual(
  3,
  (self: NamedProperty<string, any, any>, event: EventLike, value: (event: never) => unknown) =>
    withSource(self, { _tag: "RetractedBy", event, value } satisfies RetractedBy),
);

/** Say where a property's pairs come from. Read by whatever binds the ontology to data. @internal */
export const withSource = <P extends NamedProperty<string, any, any>>(
  self: P,
  source: unknown,
): P => {
  const term = termOf(self);
  return propertyNode<NamedProperty>({ ...term, sources: [...term.sources, source] }) as P;
};

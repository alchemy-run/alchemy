/**
 * Class expressions and the axioms said of a named class. Every combinator
 * takes its subject first, or last through `pipe`, and is named after its
 * keyword in OWL's Manchester syntax.
 *
 * @module
 */
import { dual } from "effect/Function";
import {
  type Annotations,
  type Cardinality,
  type ClassExpression,
  type ClassInput,
  type AggregateLike,
  classNode,
  type ComplementOf,
  type HasSelf,
  type HasValue,
  type IndividualOf,
  type IntersectionOf,
  isProperty,
  type NamedClass,
  type OneOf,
  type PropertyExpression,
  type AllValuesFrom,
  type SomeValuesFrom,
  termOf,
  toClass,
  type UnionOf,
} from "./Expression.ts";

/**
 * A class with a name. On its own it has the individuals said to be of it
 * (`Ontology.declare`); pipe `equivalentTo` to compute them from an
 * expression, or `subClassOf` to say what must hold of each.
 *
 * **Example:** A class computed from an expression
 * ```typescript
 * export class Overdrawn extends Ontology.Class("Overdrawn").pipe(
 *   Ontology.equivalentTo(
 *     Ontology.and(Account, Ontology.some(Balance, Cents.check(Schema.isLessThan(0)))),
 *   ),
 * ) {}
 * ```
 */
export const make = <const Name extends string>(
  name: Name,
  annotations: Annotations = {},
): NamedClass<Name, unknown> =>
  classNode<NamedClass<Name, unknown>>({
    _tag: "Class",
    name,
    id: undefined,
    subClassOf: [],
    equivalentTo: [],
    disjointWith: [],
    annotations,
  });

/** A named class, or an aggregate standing for one. */
type Named<Name extends string = string, I = unknown> =
  | NamedClass<Name, I>
  | (AggregateLike<I> & { readonly aggregateName: Name });

type NameOf<C> =
  C extends NamedClass<infer Name, any>
    ? Name
    : C extends { readonly aggregateName: infer Name extends string }
      ? Name
      : string;

const named = (self: Named): NamedClass => toClass(self as ClassInput) as NamedClass;

/**
 * Every individual of the class is one of `other` (OWL `SubClassOf`). A
 * restriction as `other` is what must hold of each individual, and
 * `Ontology.violations` reports the ones it does not hold of.
 */
export const subClassOf: {
  <C extends ClassInput>(
    other: C,
  ): <S extends Named>(self: S) => NamedClass<NameOf<S>, IndividualOf<S> & IndividualOf<C>>;
  <S extends Named, C extends ClassInput>(
    self: S,
    other: C,
  ): NamedClass<NameOf<S>, IndividualOf<S> & IndividualOf<C>>;
} = dual(2, (self: Named, other: ClassInput) => {
  const cls = named(self);
  return classNode<NamedClass>({ ...cls, subClassOf: [...cls.subClassOf, toClass(other)] });
});

/**
 * The class has exactly the individuals of `other` (OWL
 * `EquivalentClasses`): its members are computed.
 */
export const equivalentTo: {
  <C extends ClassInput>(
    other: C,
  ): <S extends Named>(self: S) => NamedClass<NameOf<S>, IndividualOf<S> & IndividualOf<C>>;
  <S extends Named, C extends ClassInput>(
    self: S,
    other: C,
  ): NamedClass<NameOf<S>, IndividualOf<S> & IndividualOf<C>>;
} = dual(2, (self: Named, other: ClassInput) => {
  const cls = named(self);
  return classNode<NamedClass>({ ...cls, equivalentTo: [...cls.equivalentTo, toClass(other)] });
});

/** The class shares no individual with `other` (OWL `DisjointClasses`). */
export const disjointWith: {
  (other: ClassInput): <S extends Named>(self: S) => NamedClass<NameOf<S>, IndividualOf<S>>;
  <S extends Named>(self: S, other: ClassInput): NamedClass<NameOf<S>, IndividualOf<S>>;
} = dual(2, (self: Named, other: ClassInput) => {
  const cls = named(self);
  return classNode<NamedClass>({ ...cls, disjointWith: [...cls.disjointWith, toClass(other)] });
});

/** The individuals of both (OWL `ObjectIntersectionOf`, Manchester `and`). */
export const and: {
  <B extends ClassInput>(
    that: B,
  ): <A extends ClassInput>(self: A) => IntersectionOf<IndividualOf<A> & IndividualOf<B>>;
  <A extends ClassInput, B extends ClassInput>(
    self: A,
    that: B,
  ): IntersectionOf<IndividualOf<A> & IndividualOf<B>>;
} = dual(2, (self: ClassInput, that: ClassInput) =>
  classNode<IntersectionOf>({
    _tag: "IntersectionOf",
    operands: flatten("IntersectionOf", [self, that]),
  }),
);

/** The individuals of either (OWL `ObjectUnionOf`, Manchester `or`). */
export const or: {
  <B extends ClassInput>(
    that: B,
  ): <A extends ClassInput>(self: A) => UnionOf<IndividualOf<A> | IndividualOf<B>>;
  <A extends ClassInput, B extends ClassInput>(
    self: A,
    that: B,
  ): UnionOf<IndividualOf<A> | IndividualOf<B>>;
} = dual(2, (self: ClassInput, that: ClassInput) =>
  classNode<UnionOf>({ _tag: "UnionOf", operands: flatten("UnionOf", [self, that]) }),
);

// `and(and(A, B), C)` is one intersection of three, as OWL writes it.
const flatten = (
  tag: "IntersectionOf" | "UnionOf",
  inputs: ReadonlyArray<ClassInput>,
): ReadonlyArray<ClassExpression> =>
  inputs.map(toClass).flatMap((operand) => (operand._tag === tag ? operand.operands : [operand]));

/**
 * The individuals that are not of the class (OWL `ObjectComplementOf`,
 * Manchester `not`). It is evaluated over what is known: an individual
 * nothing says is of the class is not of it.
 */
export const not = <A extends ClassInput>(self: A): ComplementOf<IndividualOf<A>> =>
  classNode<ComplementOf<IndividualOf<A>>>({ _tag: "ComplementOf", operand: toClass(self) });

/** Exactly these individuals (OWL `ObjectOneOf`). */
export const oneOf = <const I>(...individuals: ReadonlyArray<I>): OneOf<I> =>
  classNode<OneOf<I>>({ _tag: "OneOf", individuals });

/** What a filler is refused with when its individuals are not values of the property. */
interface NotInRange<R> {
  readonly "the filler's individuals are not values of the property, whose range is": R;
}

type Fits<C, R> = [IndividualOf<C>] extends [R] ? unknown : NotInRange<R>;

/**
 * The individuals with at least one value of the property in `filler` (OWL
 * `ObjectSomeValuesFrom`, Manchester `some`).
 */
export const some: {
  <C extends ClassInput>(
    filler: C,
  ): <D, R>(property: PropertyExpression<D, R> & Fits<C, R>) => SomeValuesFrom<D>;
  <D, R, C extends ClassInput>(
    property: PropertyExpression<D, R>,
    filler: C & Fits<C, R>,
  ): SomeValuesFrom<D>;
} = dual(2, (property: PropertyExpression, filler: ClassInput) =>
  classNode<SomeValuesFrom>({
    _tag: "SomeValuesFrom",
    property: termOf(property),
    filler: toClass(filler),
  }),
);

/**
 * The individuals whose every value of the property is in `filler` (OWL
 * `ObjectAllValuesFrom`, Manchester `only`). One with no value at all is
 * among them.
 */
export const only: {
  <C extends ClassInput>(
    filler: C,
  ): <D, R>(property: PropertyExpression<D, R> & Fits<C, R>) => AllValuesFrom<D>;
  <D, R, C extends ClassInput>(
    property: PropertyExpression<D, R>,
    filler: C & Fits<C, R>,
  ): AllValuesFrom<D>;
} = dual(2, (property: PropertyExpression, filler: ClassInput) =>
  classNode<AllValuesFrom>({
    _tag: "AllValuesFrom",
    property: termOf(property),
    filler: toClass(filler),
  }),
);

/** The individuals with this value of the property (OWL `ObjectHasValue`, Manchester `value`). */
export const value: {
  <const V>(
    value: V,
  ): <D, R>(
    property: PropertyExpression<D, R> & ([V] extends [R] ? unknown : NotInRange<R>),
  ) => HasValue<D>;
  <D, R>(property: PropertyExpression<D, R>, value: R): HasValue<D>;
} = dual(2, (property: PropertyExpression, value: unknown) =>
  classNode<HasValue>({ _tag: "HasValue", property: termOf(property), value }),
);

/** The individuals the property relates to themselves (OWL `ObjectHasSelf`). */
export const self = <D, R>(property: PropertyExpression<D, R>): HasSelf<D> =>
  classNode<HasSelf<D>>({ _tag: "HasSelf", property: termOf(property) });

const cardinality = (tag: Cardinality["_tag"]) =>
  dual(
    (args: IArguments) => isProperty(args[0]),
    (property: PropertyExpression, count: number, filler?: ClassInput) =>
      classNode<Cardinality>({
        _tag: tag,
        property: termOf(property),
        cardinality: count,
        filler: filler === undefined ? undefined : toClass(filler),
      }),
  );

interface Count {
  <C extends ClassInput = never>(
    count: number,
    filler?: C,
  ): <D, R>(
    property: PropertyExpression<D, R> & ([C] extends [never] ? unknown : Fits<C, R>),
  ) => Cardinality<D>;
  <D, R, C extends ClassInput = never>(
    property: PropertyExpression<D, R>,
    count: number,
    filler?: C & Fits<C, R>,
  ): Cardinality<D>;
}

/**
 * The individuals with at least `count` values of the property, counted
 * within `filler` when given (OWL `ObjectMinCardinality`, Manchester `min`).
 */
export const min: Count = cardinality("MinCardinality") as Count;

/**
 * The individuals with at most `count` values of the property (OWL
 * `ObjectMaxCardinality`, Manchester `max`). One with no value is among them.
 */
export const max: Count = cardinality("MaxCardinality") as Count;

/** The individuals with exactly `count` values of the property (OWL `ObjectExactCardinality`, Manchester `exactly`). */
export const exactly: Count = cardinality("ExactCardinality") as Count;

/**
 * The ontology's two kinds of value: class expressions and property
 * expressions. Each node is named after its node in the OWL 2 structural
 * specification, so an export to OWL is a fold over it.
 *
 * OWL keeps an `Object*` and a `Data*` twin of most nodes. Here there is
 * one, and whether it is the object or the data form follows from the
 * property's range: a named class, or an Effect Schema.
 *
 * @module
 */
import { pipeArguments, type Pipeable } from "effect/Pipeable";
import * as Schema from "effect/Schema";

/** Marks a class expression. */
export const ClassTypeId = "~alchemy/Ontology/Class";
/** Marks a property expression. */
export const PropertyTypeId = "~alchemy/Ontology/Property";

/** What a named class or property carries for people and tools. */
export interface Annotations {
  /** What the term means, in a sentence. Shown to people and to agents. */
  readonly description?: string;
  /** The term's IRI. Without it, the ontology's namespace followed by the term's name. */
  readonly iri?: string;
}

/** Marks a named term, and gives the term a class declared from it stands for. @internal */
export const TermTypeId = "~alchemy/Ontology/Term";

/**
 * What `class Balance extends Ontology.Property(…) {}` makes instances of.
 * Nothing constructs one: a term is declared as a class for its name and
 * its type, and is used as a value.
 */
export interface Declared {
  readonly [TermTypeId]?: never;
}

interface ClassBase<I> extends Pipeable {
  readonly [ClassTypeId]: typeof ClassTypeId;
  /** Phantom: the type of the class's individuals (an id, or a data value). */
  readonly Type: I;
}

/**
 * A class with a name (OWL `Class`): a set of individuals, said to be so
 * (`declare`) or computed from its `equivalentTo` expressions. A class made
 * from an aggregate carries the schema of its ids.
 */
export interface NamedClass<Name extends string = string, I = unknown> extends ClassBase<I> {
  new (_: never): Declared;
  readonly _tag: "Class";
  readonly name: Name;
  /** The schema of its individuals' ids, when it is a kind of thing. */
  readonly id: Schema.Top | undefined;
  /** Every individual of the class is one of each of these (`SubClassOf`). */
  readonly subClassOf: ReadonlyArray<ClassExpression>;
  /** The class has exactly the individuals of each of these (`EquivalentClasses`). */
  readonly equivalentTo: ReadonlyArray<ClassExpression>;
  /** The class shares no individual with any of these (`DisjointClasses`). */
  readonly disjointWith: ReadonlyArray<ClassExpression>;
  readonly annotations: Annotations;
}

/** The values of an Effect Schema (OWL `Datatype`, with its checks as facets). */
export interface Datatype<I = unknown> extends ClassBase<I> {
  readonly _tag: "Datatype";
  readonly schema: Schema.Top;
}

/** The individuals of every operand (`ObjectIntersectionOf`). */
export interface IntersectionOf<I = unknown> extends ClassBase<I> {
  readonly _tag: "IntersectionOf";
  readonly operands: ReadonlyArray<ClassExpression>;
}

/** The individuals of any operand (`ObjectUnionOf`). */
export interface UnionOf<I = unknown> extends ClassBase<I> {
  readonly _tag: "UnionOf";
  readonly operands: ReadonlyArray<ClassExpression>;
}

/** The individuals that are not of the operand (`ObjectComplementOf`). */
export interface ComplementOf<I = unknown> extends ClassBase<I> {
  readonly _tag: "ComplementOf";
  readonly operand: ClassExpression;
}

/** Exactly the listed individuals (`ObjectOneOf`). */
export interface OneOf<I = unknown> extends ClassBase<I> {
  readonly _tag: "OneOf";
  readonly individuals: ReadonlyArray<unknown>;
}

/** The individuals with at least one value of the property in the filler (`ObjectSomeValuesFrom`). */
export interface SomeValuesFrom<I = unknown> extends ClassBase<I> {
  readonly _tag: "SomeValuesFrom";
  readonly property: PropertyExpression;
  readonly filler: ClassExpression;
}

/** The individuals whose every value of the property is in the filler (`ObjectAllValuesFrom`). */
export interface AllValuesFrom<I = unknown> extends ClassBase<I> {
  readonly _tag: "AllValuesFrom";
  readonly property: PropertyExpression;
  readonly filler: ClassExpression;
}

/** The individuals with this value of the property (`ObjectHasValue`). */
export interface HasValue<I = unknown> extends ClassBase<I> {
  readonly _tag: "HasValue";
  readonly property: PropertyExpression;
  readonly value: unknown;
}

/** The individuals the property relates to themselves (`ObjectHasSelf`). */
export interface HasSelf<I = unknown> extends ClassBase<I> {
  readonly _tag: "HasSelf";
  readonly property: PropertyExpression;
}

/** The individuals with a number of values of the property, counted within the filler when there is one. */
export interface Cardinality<I = unknown> extends ClassBase<I> {
  readonly _tag: "MinCardinality" | "MaxCardinality" | "ExactCardinality";
  readonly property: PropertyExpression;
  readonly cardinality: number;
  readonly filler: ClassExpression | undefined;
}

/** A set of individuals: a named class, an Effect Schema's values, or an expression over them. */
export type ClassExpression<I = unknown> =
  | NamedClass<string, I>
  | Datatype<I>
  | IntersectionOf<I>
  | UnionOf<I>
  | ComplementOf<I>
  | OneOf<I>
  | SomeValuesFrom<I>
  | AllValuesFrom<I>
  | HasValue<I>
  | HasSelf<I>
  | Cardinality<I>;

/** What may be said of a property (OWL's property characteristics). */
export type Characteristic =
  | "Functional"
  | "InverseFunctional"
  | "Transitive"
  | "Symmetric"
  | "Asymmetric"
  | "Irreflexive";

interface PropertyBase<D, R> extends Pipeable {
  readonly [PropertyTypeId]: typeof PropertyTypeId;
  /** Phantom: the type of the individuals the property is of. */
  readonly Domain: D;
  /** Phantom: the type of its values. */
  readonly Range: R;
}

/**
 * A property with a name (OWL `ObjectProperty` or `DataProperty`): a set of
 * pairs, each from an individual of its domain to an individual or a value
 * of its range.
 */
export interface NamedProperty<
  Name extends string = string,
  D = unknown,
  R = unknown,
> extends PropertyBase<D, R> {
  new (_: never): Declared;
  readonly _tag: "Property";
  readonly name: Name;
  readonly domain: ClassExpression<D>;
  readonly range: ClassExpression<R>;
  readonly characteristics: ReadonlyArray<Characteristic>;
  /** Every pair of the property is a pair of each of these (`SubObjectPropertyOf`). */
  readonly subPropertyOf: ReadonlyArray<PropertyExpression>;
  /** Every pair of each of these, a chain included, is a pair of the property. */
  readonly superPropertyOf: ReadonlyArray<PropertyExpression>;
  /** The property has each of these the other way round (`InverseObjectProperties`). */
  readonly inverseOf: ReadonlyArray<PropertyExpression>;
  /** Where its pairs come from, as whatever binds the ontology to data reads them. */
  readonly sources: ReadonlyArray<unknown>;
  readonly annotations: Annotations;
}

/** A property the other way round (`ObjectInverseOf`). */
export interface InverseOf<D = unknown, R = unknown> extends PropertyBase<D, R> {
  readonly _tag: "InverseOf";
  readonly property: PropertyExpression;
}

/** One property followed by the next (`ObjectPropertyChain`). */
export interface PropertyChain<D = unknown, R = unknown> extends PropertyBase<D, R> {
  readonly _tag: "PropertyChain";
  readonly properties: ReadonlyArray<PropertyExpression>;
}

/** A set of pairs: a named property, its inverse, or a chain. */
export type PropertyExpression<D = unknown, R = unknown> =
  | NamedProperty<string, D, R>
  | InverseOf<D, R>
  | PropertyChain<D, R>;

/**
 * An aggregate of `@alchemy.run/domain`, read by its shape so this module
 * needs nothing of that package: a kind of thing, identified by its id.
 */
export interface AggregateLike<I = unknown> {
  readonly kind: "Aggregate";
  readonly aggregateName: string;
  readonly definition: { readonly id: Schema.Top & { readonly Type: I } };
}

/** What may stand where a class is expected: an expression, an Effect Schema, or an aggregate. */
export type ClassInput<I = unknown> =
  | ClassExpression<I>
  | AggregateLike<I>
  | (Schema.Top & { readonly Type: I });

/** The type of a class's individuals. */
export type IndividualOf<C> =
  C extends ClassBase<infer I>
    ? I
    : C extends AggregateLike<infer I>
      ? I
      : C extends Schema.Top
        ? C["Type"]
        : never;

/** Is this a class expression? */
export const isClass = (u: unknown): u is ClassExpression =>
  (typeof u === "object" || typeof u === "function") && u !== null && ClassTypeId in u;

/** Is this a property expression? */
export const isProperty = (u: unknown): u is PropertyExpression =>
  (typeof u === "object" || typeof u === "function") && u !== null && PropertyTypeId in u;

const isAggregate = (u: unknown): u is AggregateLike =>
  (typeof u === "object" || typeof u === "function") &&
  u !== null &&
  (u as { readonly kind?: unknown }).kind === "Aggregate" &&
  typeof (u as { readonly aggregateName?: unknown }).aggregateName === "string";

const proto = {
  pipe() {
    return pipeArguments(this, arguments);
  },
};

/**
 * The term a value stands for: a class declared from a term stands for that
 * term, whatever the class is called, and anything else for itself. Every
 * function that is handed a term reads it through this.
 *
 * @internal
 */
export const termOf = <T>(value: T): T =>
  typeof value === "function" && TermTypeId in value
    ? (value as unknown as { readonly [TermTypeId]: T })[TermTypeId]
    : value;

/**
 * A constructor carrying `fields` as its own properties, so that a class can
 * be declared from it. A class's own `name` is the class's, which is why a
 * declared class is read through `termOf`.
 *
 * @internal
 */
export const declarable = <T>(fields: object): T => {
  const term = class {};
  for (const key of Object.keys(fields)) {
    Object.defineProperty(term, key, {
      value: (fields as Record<string, unknown>)[key],
      enumerable: true,
      configurable: true,
    });
  }
  Object.defineProperty(term, "pipe", {
    value(this: unknown) {
      return pipeArguments(termOf(this), arguments);
    },
  });
  Object.defineProperty(term, TermTypeId, { value: term });
  return term as T;
};

/** Build a class expression node. @internal */
export const classNode = <C extends ClassExpression>(
  node: Omit<C, typeof ClassTypeId | "Type" | "pipe">,
): C =>
  (node as { readonly _tag: string })._tag === "Class"
    ? declarable<C>({ [ClassTypeId]: ClassTypeId, ...node })
    : (Object.assign(Object.create(proto), { [ClassTypeId]: ClassTypeId }, node) as C);

/** Build a property expression node. @internal */
export const propertyNode = <P extends PropertyExpression>(
  node: Omit<P, typeof PropertyTypeId | "Domain" | "Range" | "pipe">,
): P =>
  (node as { readonly _tag: string })._tag === "Property"
    ? declarable<P>({ [PropertyTypeId]: PropertyTypeId, ...node })
    : (Object.assign(Object.create(proto), { [PropertyTypeId]: PropertyTypeId }, node) as P);

// One class per aggregate and one datatype per schema, so the same input is
// the same node wherever it is used.
const aggregates = new WeakMap<object, NamedClass>();
const datatypes = new WeakMap<object, Datatype>();

/** The class an input stands for. */
export const toClass = <I>(input: ClassInput<I>): ClassExpression<I> => {
  if (isClass(input)) return termOf(input) as ClassExpression<I>;
  if (isAggregate(input)) {
    const known = aggregates.get(input);
    if (known) return known as NamedClass<string, I>;
    const made = classNode<NamedClass<string, I>>({
      _tag: "Class",
      name: input.aggregateName,
      id: input.definition.id,
      subClassOf: [],
      equivalentTo: [],
      disjointWith: [],
      annotations: {},
    });
    aggregates.set(input, made);
    return made;
  }
  const known = datatypes.get(input);
  if (known) return known as Datatype<I>;
  const made = classNode<Datatype<I>>({ _tag: "Datatype", schema: input as Schema.Top });
  datatypes.set(input, made);
  return made;
};

/** The class a property's subjects are of. */
export const domainOf = (property: PropertyExpression): ClassExpression =>
  property._tag === "Property"
    ? property.domain
    : property._tag === "InverseOf"
      ? rangeOf(property.property)
      : domainOf(property.properties[0]!);

/** The class a property's values are of. */
export const rangeOf = (property: PropertyExpression): ClassExpression =>
  property._tag === "Property"
    ? property.range
    : property._tag === "InverseOf"
      ? domainOf(property.property)
      : rangeOf(property.properties[property.properties.length - 1]!);

/** Whether a property's values are data (an Effect Schema's), not individuals. */
export const isDataProperty = (property: PropertyExpression): boolean =>
  rangeOf(property)._tag === "Datatype";

/** Whether two values are the same individual or the same data value. */
export const sameValue = (a: unknown, b: unknown): boolean => keyOf(a) === keyOf(b);

/** A value as a map key: a string as itself, anything else as its type and JSON. */
export const keyOf = (value: unknown): string =>
  typeof value === "string" ? `s:${value}` : `${typeof value}:${JSON.stringify(value)}`;

/** Does a value satisfy an Effect Schema? Cached per schema. */
const guards = new WeakMap<object, (u: unknown) => boolean>();
export const satisfies = (schema: Schema.Top, value: unknown): boolean => {
  let guard = guards.get(schema);
  if (!guard) {
    guard = Schema.is(schema as Schema.Top & { readonly DecodingServices: never });
    guards.set(schema, guard);
  }
  return guard(value);
};

/**
 * An ontology: every named class and property of a namespace, with what is
 * said of each gathered in one place.
 *
 * @module
 */
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import {
  type AggregateLike,
  type ClassExpression,
  type ClassInput,
  type NamedClass,
  type NamedProperty,
  type PropertyExpression,
  classNode,
  type Declared,
  declarable,
  propertyNode,
  termOf,
  toClass,
} from "./Expression.ts";
import type { Store } from "./Store.ts";

/** Type-level identity of an ontology's store in an Effect's requirements. */
export interface StoreKey<Name extends string> {
  readonly "~alchemy/Ontology/Store": Name;
}

/**
 * Which individuals of a kind of thing the caller may read, as a class
 * expression. It is an Effect, so it can ask who is calling.
 */
export interface Readable<R = never> {
  readonly kind: NamedClass;
  readonly rule: Effect.Effect<ClassInput<any>, never, R>;
}

/** An ontology's terms: what its expressions and exports are read from. */
export interface Terms {
  readonly name: string;
  /** What each term's name is appended to for its IRI, ending in `#` or `/`. */
  readonly namespace: string;
  readonly classes: ReadonlyMap<string, NamedClass>;
  readonly properties: ReadonlyMap<string, NamedProperty>;
}

/**
 * Every named class and property of a namespace. `R` is what a read of it
 * requires beside its store: whatever its `readable` rules ask for.
 */
export interface Ontology<Name extends string = string, R = never> extends Terms {
  new (_: never): Declared;
  readonly name: Name;
  /** Who may read each kind of thing, by the kind's name. A kind without a rule is read by nobody. */
  readonly readable: ReadonlyMap<string, Readable<R>>;
  /** The service that holds the ontology's facts. Provide it with a store Layer. */
  readonly Store: Context.Service<StoreKey<Name>, Store>;
}

/**
 * Say which individuals of a kind of thing the caller may read. The rule is
 * a class expression, so it is applied inside the query: a set is filtered
 * where it is computed, and a count never includes what was left out.
 *
 * **Example:** A customer reads the accounts they hold; an agent reads any
 * ```typescript
 * export const AccountReadable = Ontology.readable(
 *   Account,
 *   Effect.gen(function* () {
 *     const actor = yield* CurrentActor;
 *     return actor._tag === "Customer" ? Ontology.value(HeldBy, actor.customerId) : Account;
 *   }),
 * );
 * ```
 */
export const readable = <R>(
  kind: NamedClass<string, any> | AggregateLike<any>,
  rule: Effect.Effect<ClassInput<any>, never, R>,
): Readable<R> => ({ kind: toClass(kind as ClassInput) as NamedClass, rule });

const unique = <A>(items: ReadonlyArray<A>): ReadonlyArray<A> => [...new Set(items)];

/**
 * Gather the listed classes and properties, and every named term they
 * mention, into one ontology. A name stated in several places (an aggregate
 * used bare in one expression, and with `subClassOf` in another) is one
 * term carrying everything said of it.
 *
 * **Example:** The bank's ontology
 * ```typescript
 * export class BankOntology extends Ontology.Graph("Bank", {
 *   namespace: "https://acme.example/bank#",
 *   classes: [Overdrawn, PremiumCustomer],
 *   properties: [HeldBy, Balance],
 * }) {}
 * ```
 */
export const make = <const Name extends string, R = never>(
  name: Name,
  given: {
    readonly namespace?: string;
    readonly classes?: ReadonlyArray<ClassInput<any>>;
    readonly properties?: ReadonlyArray<NamedProperty<string, any, any>>;
    readonly readable?: ReadonlyArray<Readable<R>>;
  },
): Ontology<Name, R> => {
  const classes = new Map<string, NamedClass>();
  const properties = new Map<string, NamedProperty>();
  const seen = new Set<object>();

  const visitClass = (expression: ClassExpression): void => {
    if (seen.has(expression)) return;
    seen.add(expression);
    switch (expression._tag) {
      case "Class": {
        const known = classes.get(expression.name);
        classes.set(
          expression.name,
          known === undefined
            ? expression
            : classNode<NamedClass>({
                ...known,
                id: known.id ?? expression.id,
                subClassOf: unique([...known.subClassOf, ...expression.subClassOf]),
                equivalentTo: unique([...known.equivalentTo, ...expression.equivalentTo]),
                disjointWith: unique([...known.disjointWith, ...expression.disjointWith]),
                annotations: { ...expression.annotations, ...known.annotations },
              }),
        );
        [...expression.subClassOf, ...expression.equivalentTo, ...expression.disjointWith].forEach(
          visitClass,
        );
        return;
      }
      case "Datatype":
      case "OneOf":
        return;
      case "IntersectionOf":
      case "UnionOf":
        expression.operands.forEach(visitClass);
        return;
      case "ComplementOf":
        visitClass(expression.operand);
        return;
      case "SomeValuesFrom":
      case "AllValuesFrom":
        visitProperty(expression.property);
        visitClass(expression.filler);
        return;
      case "HasValue":
      case "HasSelf":
        visitProperty(expression.property);
        return;
      case "MinCardinality":
      case "MaxCardinality":
      case "ExactCardinality":
        visitProperty(expression.property);
        if (expression.filler) visitClass(expression.filler);
        return;
    }
  };

  const visitProperty = (expression: PropertyExpression): void => {
    if (seen.has(expression)) return;
    seen.add(expression);
    switch (expression._tag) {
      case "Property": {
        const known = properties.get(expression.name);
        properties.set(
          expression.name,
          known === undefined
            ? expression
            : propertyNode<NamedProperty>({
                ...known,
                characteristics: unique([...known.characteristics, ...expression.characteristics]),
                subPropertyOf: unique([...known.subPropertyOf, ...expression.subPropertyOf]),
                superPropertyOf: unique([...known.superPropertyOf, ...expression.superPropertyOf]),
                inverseOf: unique([...known.inverseOf, ...expression.inverseOf]),
                sources: unique([...known.sources, ...expression.sources]),
                annotations: { ...expression.annotations, ...known.annotations },
              }),
        );
        visitClass(expression.domain);
        visitClass(expression.range);
        [
          ...expression.subPropertyOf,
          ...expression.superPropertyOf,
          ...expression.inverseOf,
        ].forEach(visitProperty);
        return;
      }
      case "InverseOf":
        visitProperty(expression.property);
        return;
      case "PropertyChain":
        expression.properties.forEach(visitProperty);
        return;
    }
  };

  (given.classes ?? []).forEach((input) => visitClass(toClass(input)));
  (given.properties ?? []).map(termOf).forEach(visitProperty);
  (given.readable ?? []).forEach((rule) => visitClass(rule.kind));
  return declarable<Ontology<Name, R>>({
    name,
    namespace: given.namespace ?? `urn:${name}#`,
    classes,
    properties,
    readable: new Map((given.readable ?? []).map((rule) => [rule.kind.name, rule])),
    Store: Context.Service<StoreKey<Name>, Store>()(`alchemy/Ontology/Store/${name}`),
  });
};

/** A term's IRI: its own, or the ontology's namespace followed by its name. */
export const iriOf = (ontology: Terms, term: NamedClass | NamedProperty): string =>
  term.annotations.iri ?? `${ontology.namespace}${term.name}`;

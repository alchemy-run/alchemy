/**
 * What an ontology's expressions mean over a set of facts, evaluated
 * closed-world: only what the facts say, or what follows from them, is
 * true. That is what lets a restriction be checked, and `not` be answered.
 *
 * It is pure, and it holds everything in memory. A store that keeps facts
 * in a database may use it over what it loads, or compile expressions to
 * its own query language instead.
 *
 * @module
 */
import {
  type ClassExpression,
  domainOf,
  keyOf,
  type NamedClass,
  type NamedProperty,
  type PropertyExpression,
  satisfies,
  termOf,
} from "./Expression.ts";
import type { Terms } from "./Vocabulary.ts";

/** What is known: each property's stated pairs, and each class's stated individuals. */
export interface Facts {
  /** The pairs stated of a named property, each from a subject to a value. */
  readonly pairs: (property: string) => Iterable<readonly [subject: unknown, value: unknown]>;
  /** The individuals stated to be of a named class. */
  readonly individuals: (cls: string) => Iterable<unknown>;
}

/** A rule of the ontology that the facts break. */
export interface Violation {
  /** The class or property the rule is stated on. */
  readonly term: string;
  /** Which kind of rule. */
  readonly rule:
    | "SubClassOf"
    | "DisjointClasses"
    | "Range"
    | Exclude<NamedProperty["characteristics"][number], "Transitive" | "Symmetric">;
  /** The individual the rule does not hold of. */
  readonly individual: unknown;
  /** What breaks it: the values a functional property has, or the class the individual is not of. */
  readonly detail: ReadonlyArray<unknown>;
}

/** A property's pairs, indexed both ways. */
class Pairs {
  readonly bySubject = new Map<string, Map<string, readonly [unknown, unknown]>>();
  readonly byValue = new Map<string, Map<string, readonly [unknown, unknown]>>();
  size = 0;
  add(subject: unknown, value: unknown): boolean {
    const s = keyOf(subject);
    const v = keyOf(value);
    let values = this.bySubject.get(s);
    if (values?.has(v)) return false;
    if (!values) this.bySubject.set(s, (values = new Map()));
    const pair = [subject, value] as const;
    values.set(v, pair);
    let subjects = this.byValue.get(v);
    if (!subjects) this.byValue.set(v, (subjects = new Map()));
    subjects.set(s, pair);
    this.size++;
    return true;
  }
  has(subject: unknown, value: unknown): boolean {
    return this.bySubject.get(keyOf(subject))?.has(keyOf(value)) ?? false;
  }
  *[Symbol.iterator](): Generator<readonly [unknown, unknown]> {
    for (const values of this.bySubject.values()) yield* values.values();
  }
  values(subject: unknown): ReadonlyArray<unknown> {
    return [...(this.bySubject.get(keyOf(subject))?.values() ?? [])].map(([, value]) => value);
  }
  subjects(value: unknown): ReadonlyArray<unknown> {
    return [...(this.byValue.get(keyOf(value))?.values() ?? [])].map(([subject]) => subject);
  }
}

/** The answers an ontology gives over one set of facts. */
export interface Evaluation {
  /**
   * The individuals of a class. `undefined` when they cannot be listed: a
   * datatype, a complement, or an expression made only of those, describes
   * individuals without naming any.
   */
  readonly members: (expression: ClassExpression) => ReadonlyArray<unknown> | undefined;
  /** Whether an individual, or a data value, is of a class. */
  readonly has: (expression: ClassExpression, individual: unknown) => boolean;
  /** A subject's values of a property. */
  readonly values: (property: PropertyExpression, subject: unknown) => ReadonlyArray<unknown>;
  /** The subjects with a value of a property. */
  readonly subjects: (property: PropertyExpression, value: unknown) => ReadonlyArray<unknown>;
  /** Every rule of the ontology the facts break. */
  readonly violations: () => ReadonlyArray<Violation>;
}

/** Evaluate an ontology over a set of facts. Answers are computed once and kept. */
export const evaluate = (ontology: Terms, facts: Facts): Evaluation => {
  // ------------------------------------------------------------ properties
  // Every named property's pairs, grown until nothing a characteristic, an
  // inverse, a sub-property or a chain implies is missing.
  let extensions: Map<string, Pairs> | undefined;
  const extensionsOf = (): Map<string, Pairs> => {
    if (extensions) return extensions;
    const made = new Map<string, Pairs>();
    for (const name of ontology.properties.keys()) {
      const pairs = new Pairs();
      for (const [subject, value] of facts.pairs(name)) pairs.add(subject, value);
      made.set(name, pairs);
    }
    const read = (expression: PropertyExpression): Iterable<readonly [unknown, unknown]> => {
      switch (expression._tag) {
        case "Property":
          return [...(made.get(expression.name) ?? [])];
        case "InverseOf":
          return [...read(expression.property)].map(([s, v]) => [v, s] as const);
        case "PropertyChain": {
          let pairs = [...read(expression.properties[0]!)];
          for (const next of expression.properties.slice(1)) {
            const step = new Pairs();
            for (const [s, v] of read(next)) step.add(s, v);
            pairs = pairs.flatMap(([s, middle]) => step.values(middle).map((v) => [s, v] as const));
          }
          return pairs;
        }
      }
    };
    const addAll = (
      to: Pairs | undefined,
      pairs: Iterable<readonly [unknown, unknown]>,
    ): boolean => {
      let grew = false;
      if (to) for (const [s, v] of pairs) grew = to.add(s, v) || grew;
      return grew;
    };
    for (let grew = true; grew;) {
      grew = false;
      for (const property of ontology.properties.values()) {
        const own = made.get(property.name)!;
        if (property.characteristics.includes("Symmetric")) {
          grew =
            addAll(
              own,
              [...own].map(([s, v]) => [v, s] as const),
            ) || grew;
        }
        if (property.characteristics.includes("Transitive")) {
          grew =
            addAll(
              own,
              [...own].flatMap(([s, middle]) => own.values(middle).map((v) => [s, v] as const)),
            ) || grew;
        }
        for (const sub of property.superPropertyOf) grew = addAll(own, read(sub)) || grew;
        for (const sup of property.subPropertyOf) {
          if (sup._tag === "Property") grew = addAll(made.get(sup.name), [...own]) || grew;
        }
        for (const other of property.inverseOf) {
          grew =
            addAll(
              own,
              [...read(other)].map(([s, v]) => [v, s] as const),
            ) || grew;
          if (other._tag === "Property") {
            grew =
              addAll(
                made.get(other.name),
                [...own].map(([s, v]) => [v, s] as const),
              ) || grew;
          }
        }
      }
    }
    return (extensions = made);
  };

  const derived = new WeakMap<object, Pairs>();
  const pairsOf = (expression: PropertyExpression): Pairs => {
    if (expression._tag === "Property") {
      return extensionsOf().get(expression.name) ?? new Pairs();
    }
    const known = derived.get(expression);
    if (known) return known;
    const pairs = new Pairs();
    if (expression._tag === "InverseOf") {
      for (const [s, v] of pairsOf(expression.property)) pairs.add(v, s);
    } else {
      let current = [...pairsOf(expression.properties[0]!)];
      for (const next of expression.properties.slice(1)) {
        const step = pairsOf(next);
        current = current.flatMap(([s, middle]) => step.values(middle).map((v) => [s, v] as const));
      }
      for (const [s, v] of current) pairs.add(s, v);
    }
    derived.set(expression, pairs);
    return pairs;
  };

  // --------------------------------------------------------------- classes
  const namedMembers = new Map<string, Map<string, unknown>>();
  const inProgress = new Set<string>();

  /** The individuals of a named class, by key. */
  const membersOfNamed = (name: string): Map<string, unknown> => {
    const known = namedMembers.get(name);
    if (known) return known;
    // A class defined through itself contributes nothing more to itself.
    if (inProgress.has(name)) return new Map();
    inProgress.add(name);
    const found = new Map<string, unknown>();
    const add = (individuals: Iterable<unknown> | undefined) => {
      for (const individual of individuals ?? []) found.set(keyOf(individual), individual);
    };
    add(facts.individuals(name));
    const cls = ontology.classes.get(name);
    for (const definition of cls?.equivalentTo ?? []) {
      const defined = membersOf(definition);
      add(defined);
    }
    const isNamed = (expression: ClassExpression) =>
      expression._tag === "Class" && expression.name === name;
    // What is said to be a subclass of it, or equivalent to it, is of it.
    for (const other of ontology.classes.values()) {
      if (other.name === name) continue;
      if (other.subClassOf.some(isNamed) || other.equivalentTo.some(isNamed)) {
        add(membersOfNamed(other.name).values());
      }
    }
    // The subject of a property is of its domain, and its value of its range.
    for (const property of ontology.properties.values()) {
      if (isNamed(property.domain)) add([...pairsOf(property)].map(([subject]) => subject));
      if (isNamed(property.range)) add([...pairsOf(property)].map(([, value]) => value));
    }
    inProgress.delete(name);
    // Only an answer no class in progress was left out of is kept.
    if (inProgress.size === 0) namedMembers.set(name, found);
    return found;
  };

  const count = (
    expression: Extract<ClassExpression, { readonly cardinality: number }>,
    subject: unknown,
  ) => {
    const values = pairsOf(expression.property).values(subject);
    const filler = expression.filler;
    return filler === undefined
      ? values.length
      : values.filter((value) => has(filler, value)).length;
  };

  const subjectsOf = (property: PropertyExpression): ReadonlyArray<unknown> => {
    const pairs = pairsOf(property);
    return [...pairs.bySubject.values()].map((values) => values.values().next().value![0]);
  };

  const has = (expression: ClassExpression, individual: unknown): boolean => {
    switch (expression._tag) {
      case "Class":
        return membersOfNamed(expression.name).has(keyOf(individual));
      case "Datatype":
        return satisfies(expression.schema, individual);
      case "IntersectionOf":
        return expression.operands.every((operand) => has(operand, individual));
      case "UnionOf":
        return expression.operands.some((operand) => has(operand, individual));
      case "ComplementOf":
        return !has(expression.operand, individual);
      case "OneOf":
        return expression.individuals.some((one) => keyOf(one) === keyOf(individual));
      case "SomeValuesFrom":
        return pairsOf(expression.property)
          .values(individual)
          .some((value) => has(expression.filler, value));
      case "AllValuesFrom":
        return pairsOf(expression.property)
          .values(individual)
          .every((value) => has(expression.filler, value));
      case "HasValue":
        return pairsOf(expression.property).has(individual, expression.value);
      case "HasSelf":
        return pairsOf(expression.property).has(individual, individual);
      case "MinCardinality":
        return count(expression, individual) >= expression.cardinality;
      case "MaxCardinality":
        return count(expression, individual) <= expression.cardinality;
      case "ExactCardinality":
        return count(expression, individual) === expression.cardinality;
    }
  };

  /** The members of a property's domain that `keep` holds of, when the domain can be listed. */
  const ofDomain = (
    property: PropertyExpression,
    keep: (individual: unknown) => boolean,
  ): ReadonlyArray<unknown> | undefined => {
    const domain = domainOf(property);
    return membersOf(domain)?.filter(keep);
  };

  const membersOf = (expression: ClassExpression): ReadonlyArray<unknown> | undefined => {
    switch (expression._tag) {
      case "Class":
        return [...membersOfNamed(expression.name).values()];
      case "Datatype":
      case "ComplementOf":
        return undefined;
      case "OneOf":
        return expression.individuals;
      case "IntersectionOf": {
        // List the smallest operand that can be listed, and keep what the rest hold of.
        const listed = expression.operands
          .map((operand) => membersOf(operand))
          .filter((members) => members !== undefined)
          .sort((a, b) => a.length - b.length)[0];
        return listed?.filter((individual) => has(expression, individual));
      }
      case "UnionOf": {
        const found = new Map<string, unknown>();
        for (const operand of expression.operands) {
          const members = membersOf(operand);
          if (members === undefined) return undefined;
          for (const individual of members) found.set(keyOf(individual), individual);
        }
        return [...found.values()];
      }
      case "SomeValuesFrom":
        return subjectsOf(expression.property).filter((subject) => has(expression, subject));
      case "HasValue":
        return pairsOf(expression.property).subjects(expression.value);
      case "HasSelf":
        return subjectsOf(expression.property).filter((subject) => has(expression, subject));
      case "AllValuesFrom":
      case "MaxCardinality":
        // One with no value at all is among them, so the whole domain is asked.
        return ofDomain(expression.property, (individual) => has(expression, individual));
      case "MinCardinality":
      case "ExactCardinality":
        return expression.cardinality === 0
          ? ofDomain(expression.property, (individual) => has(expression, individual))
          : subjectsOf(expression.property).filter((subject) => has(expression, subject));
    }
  };

  // ------------------------------------------------------------ violations
  const violations = (): ReadonlyArray<Violation> => {
    const found: Array<Violation> = [];
    for (const cls of ontology.classes.values()) {
      const members = [...membersOfNamed(cls.name).values()];
      for (const required of cls.subClassOf) {
        for (const individual of members) {
          if (!has(required, individual)) {
            found.push({ term: cls.name, rule: "SubClassOf", individual, detail: [required] });
          }
        }
      }
      for (const other of cls.disjointWith) {
        for (const individual of members) {
          if (has(other, individual)) {
            found.push({ term: cls.name, rule: "DisjointClasses", individual, detail: [other] });
          }
        }
      }
    }
    for (const property of ontology.properties.values()) {
      const pairs = pairsOf(property);
      const said = (rule: Violation["rule"], individual: unknown, detail: ReadonlyArray<unknown>) =>
        found.push({ term: property.name, rule, individual, detail });
      if (property.range._tag === "Datatype") {
        for (const [subject, value] of pairs) {
          if (!has(property.range, value)) said("Range", subject, [value]);
        }
      }
      for (const characteristic of property.characteristics) {
        if (characteristic === "Functional") {
          for (const values of pairs.bySubject.values()) {
            if (values.size > 1) {
              const all = [...values.values()];
              said(
                "Functional",
                all[0]![0],
                all.map(([, value]) => value),
              );
            }
          }
        } else if (characteristic === "InverseFunctional") {
          for (const subjects of pairs.byValue.values()) {
            if (subjects.size > 1) {
              const all = [...subjects.values()];
              said(
                "InverseFunctional",
                all[0]![1],
                all.map(([subject]) => subject),
              );
            }
          }
        } else if (characteristic === "Irreflexive") {
          for (const [subject, value] of pairs) {
            if (keyOf(subject) === keyOf(value)) said("Irreflexive", subject, [value]);
          }
        } else if (characteristic === "Asymmetric") {
          for (const [subject, value] of pairs) {
            if (pairs.has(value, subject)) said("Asymmetric", subject, [value]);
          }
        }
      }
    }
    return found;
  };

  return {
    members: (expression) => {
      const term = termOf(expression);
      return membersOf(term);
    },
    has: (expression, individual) => has(termOf(expression), individual),
    values: (property, subject) => {
      const term = termOf(property);
      return pairsOf(term).values(subject);
    },
    subjects: (property, value) => {
      const term = termOf(property);
      return pairsOf(term).subjects(value);
    },
    violations,
  };
};

/** The named classes an expression's individuals are kinds of: what they are, before any restriction. */
export const kindsOf = (
  ontology: Terms,
  expression: ClassExpression,
): ReadonlyArray<NamedClass> => {
  const found = new Map<string, NamedClass>();
  const seen = new Set<string>();
  const visit = (expression: ClassExpression): void => {
    switch (expression._tag) {
      case "Class": {
        if (seen.has(expression.name)) return;
        seen.add(expression.name);
        const cls = ontology.classes.get(expression.name) ?? expression;
        if (cls.id !== undefined) {
          found.set(cls.name, cls);
          return;
        }
        const parents = [...cls.equivalentTo, ...cls.subClassOf];
        if (parents.length === 0) found.set(cls.name, cls);
        else parents.forEach(visit);
        return;
      }
      case "IntersectionOf":
      case "UnionOf":
        expression.operands.forEach(visit);
        return;
      case "ComplementOf":
      case "Datatype":
      case "OneOf":
        return;
      default: {
        const domain = domainOf(expression.property);
        visit(domain);
      }
    }
  };
  const term = termOf(expression);
  visit(term);
  return [...found.values()];
};

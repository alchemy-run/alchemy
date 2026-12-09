/**
 * An ontology's expressions in OWL's Manchester syntax, the form people
 * read and write: `Account and (Balance some integer[< 0])`. It is what a
 * person, or an agent, is shown of a class or property.
 *
 * @module
 */
import { type DataRange, dataRangeOf } from "./Datatype.ts";
import {
  type ClassExpression,
  type ClassInput,
  isProperty,
  type NamedClass,
  type NamedProperty,
  type PropertyExpression,
  termOf,
  toClass,
} from "./Expression.ts";

const facetSymbol: Record<DataRange["facets"][number]["facet"], string> = {
  minInclusive: ">=",
  minExclusive: ">",
  maxInclusive: "<=",
  maxExclusive: "<",
  minLength: "minLength",
  maxLength: "maxLength",
  pattern: "pattern",
};

const literal = (value: unknown): string =>
  typeof value === "string" ? JSON.stringify(value) : String(value);

const dataRange = (range: DataRange): string => {
  if (range.oneOf) return `{${range.oneOf.map(literal).join(", ")}}`;
  const name = range.datatype === "rdfs:Literal" ? "Literal" : range.datatype.slice(4);
  const facets = [
    ...range.facets.map(({ facet, value }) => `${facetSymbol[facet]} ${literal(value)}`),
    ...range.unstated,
  ];
  return facets.length === 0 ? name : `${name}[${facets.join(", ")}]`;
};

const property = (expression: PropertyExpression): string => {
  switch (expression._tag) {
    case "Property":
      return expression.name;
    case "InverseOf":
      return `inverse (${property(expression.property)})`;
    case "PropertyChain":
      return expression.properties.map(property).join(" o ");
  }
};

const atomic = new Set(["Class", "Datatype", "OneOf"]);
const nested = (expression: ClassExpression): string =>
  atomic.has(expression._tag) ? cls(expression) : `(${cls(expression)})`;

const cardinality = { MinCardinality: "min", MaxCardinality: "max", ExactCardinality: "exactly" };

const cls = (expression: ClassExpression): string => {
  switch (expression._tag) {
    case "Class":
      return expression.name;
    case "Datatype": {
      const range = dataRangeOf(expression.schema);
      return dataRange(range);
    }
    case "IntersectionOf":
      return expression.operands.map(nested).join(" and ");
    case "UnionOf":
      return expression.operands.map(nested).join(" or ");
    case "ComplementOf":
      return `not ${nested(expression.operand)}`;
    case "OneOf":
      return `{${expression.individuals.map(literal).join(", ")}}`;
    case "SomeValuesFrom":
      return `${property(expression.property)} some ${nested(expression.filler)}`;
    case "AllValuesFrom":
      return `${property(expression.property)} only ${nested(expression.filler)}`;
    case "HasValue":
      return `${property(expression.property)} value ${literal(expression.value)}`;
    case "HasSelf":
      return `${property(expression.property)} Self`;
    default:
      return `${property(expression.property)} ${cardinality[expression._tag]} ${expression.cardinality}${
        expression.filler ? ` ${nested(expression.filler)}` : ""
      }`;
  }
};

/**
 * An expression in Manchester syntax.
 *
 * **Example:**
 * ```typescript
 * Ontology.toManchester(Ontology.and(Account, Ontology.some(Balance, Negative)));
 * // "Account and (Balance some integer[< 0])"
 * ```
 */
export const toManchester = (
  expression: ClassInput<any> | PropertyExpression<any, any>,
): string => {
  const term = termOf(expression);
  return isProperty(term) ? property(term) : cls(toClass(term as ClassInput));
};

const frame = (head: string, lines: ReadonlyArray<readonly [string, ReadonlyArray<string>]>) =>
  [
    head,
    ...lines
      .filter(([, items]) => items.length > 0)
      .map(([key, items]) => `    ${key}: ${items.join(", ")}`),
  ].join("\n");

/**
 * Everything said of a named class or property, as a Manchester frame: what
 * an agent is told a term means.
 *
 * **Example:**
 * ```typescript
 * Ontology.describe(Overdrawn);
 * // Class: Overdrawn
 * //     EquivalentTo: Account and (Balance some integer[< 0])
 * ```
 */
export const describe = (
  given: NamedClass<string, any> | NamedProperty<string, any, any>,
): string => {
  const term = termOf(given);
  return term._tag === "Class"
    ? frame(`Class: ${term.name}`, [
        [
          "Annotations",
          term.annotations.description ? [literal(term.annotations.description)] : [],
        ],
        ["EquivalentTo", term.equivalentTo.map(cls)],
        ["SubClassOf", term.subClassOf.map(cls)],
        ["DisjointWith", term.disjointWith.map(cls)],
      ])
    : frame(`${term.range._tag === "Datatype" ? "DataProperty" : "ObjectProperty"}: ${term.name}`, [
        [
          "Annotations",
          term.annotations.description ? [literal(term.annotations.description)] : [],
        ],
        ["Domain", [cls(term.domain)]],
        ["Range", [cls(term.range)]],
        ["Characteristics", [...term.characteristics]],
        ["SubPropertyOf", term.subPropertyOf.map(property)],
        [
          "SubPropertyChain",
          term.superPropertyOf.filter((p) => p._tag === "PropertyChain").map(property),
        ],
        [
          "SuperPropertyOf",
          term.superPropertyOf.filter((p) => p._tag !== "PropertyChain").map(property),
        ],
        ["InverseOf", term.inverseOf.map(property)],
      ]);
};

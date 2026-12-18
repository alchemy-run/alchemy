/**
 * An Effect Schema read as an OWL data range: its XSD datatype, the checks
 * that are XSD facets, and the checks that are not.
 *
 * @module
 */
import type * as Schema from "effect/Schema";

/** One XSD constraining facet. */
export interface Facet {
  readonly facet:
    | "minInclusive"
    | "minExclusive"
    | "maxInclusive"
    | "maxExclusive"
    | "minLength"
    | "maxLength"
    | "pattern";
  readonly value: number | string;
}

/** An Effect Schema as OWL sees it. */
export interface DataRange {
  /** The XSD datatype, or `rdfs:Literal` for a schema OWL has no datatype for. */
  readonly datatype: "xsd:integer" | "xsd:decimal" | "xsd:string" | "xsd:boolean" | "rdfs:Literal";
  readonly facets: ReadonlyArray<Facet>;
  /** The values of a schema of literals (OWL `DataOneOf`). */
  readonly oneOf: ReadonlyArray<string | number | boolean> | undefined;
  /**
   * What each check OWL cannot state expects, in words. An export leaves
   * these out, so the exported range is wider than the schema.
   */
  readonly unstated: ReadonlyArray<string>;
}

interface Check {
  readonly _tag: string;
  readonly checks?: ReadonlyArray<Check>;
  readonly annotations?: {
    readonly expected?: string;
    readonly representation?: { readonly id: string; readonly payload: unknown };
  };
}

interface Ast {
  readonly _tag: string;
  readonly checks?: ReadonlyArray<Check>;
  readonly literal?: unknown;
  readonly types?: ReadonlyArray<Ast>;
}

const isPrimitive = (u: unknown): u is string | number | boolean =>
  typeof u === "string" || typeof u === "number" || typeof u === "boolean";

const datatypeOf = (value: string | number | boolean): DataRange["datatype"] =>
  typeof value === "string"
    ? "xsd:string"
    : typeof value === "boolean"
      ? "xsd:boolean"
      : Number.isInteger(value)
        ? "xsd:integer"
        : "xsd:decimal";

/** Read an Effect Schema as an OWL data range. */
export const dataRangeOf = (schema: Schema.Top): DataRange => {
  const ast = schema.ast as unknown as Ast;
  if (ast._tag === "Literal" && isPrimitive(ast.literal)) {
    return { datatype: datatypeOf(ast.literal), facets: [], oneOf: [ast.literal], unstated: [] };
  }
  if (ast._tag === "Union" && ast.types && ast.types.length > 0) {
    const literals = ast.types.map((type) => (type._tag === "Literal" ? type.literal : undefined));
    if (literals.every(isPrimitive)) {
      const datatypes = new Set(literals.map(datatypeOf));
      return {
        datatype: datatypes.size === 1 ? [...datatypes][0]! : "rdfs:Literal",
        facets: [],
        oneOf: literals,
        unstated: [],
      };
    }
  }
  let datatype: DataRange["datatype"] =
    ast._tag === "Number"
      ? "xsd:decimal"
      : ast._tag === "String"
        ? "xsd:string"
        : ast._tag === "Boolean"
          ? "xsd:boolean"
          : "rdfs:Literal";
  const facets: Array<Facet> = [];
  const unstated: Array<string> = [];
  const number = (u: unknown): number | undefined => (typeof u === "number" ? u : undefined);
  const facet = (name: Facet["facet"], value: unknown): boolean => {
    const n = number(value);
    if (n === undefined) return false;
    facets.push({ facet: name, value: n });
    return true;
  };
  const read = (check: Check): void => {
    if (check.checks) return check.checks.forEach(read);
    const representation = check.annotations?.representation;
    const payload = (representation?.payload ?? {}) as Record<string, unknown>;
    const stated = (() => {
      switch (representation?.id) {
        case "effect/schema/isInt":
          datatype = "xsd:integer";
          return true;
        case "effect/schema/isGreaterThan":
          return facet("minExclusive", payload.exclusiveMinimum);
        case "effect/schema/isGreaterThanOrEqualTo":
          return facet("minInclusive", payload.minimum);
        case "effect/schema/isLessThan":
          return facet("maxExclusive", payload.exclusiveMaximum);
        case "effect/schema/isLessThanOrEqualTo":
          return facet("maxInclusive", payload.maximum);
        case "effect/schema/isBetween": {
          const low = facet(
            payload.exclusiveMinimum === true ? "minExclusive" : "minInclusive",
            payload.minimum,
          );
          const high = facet(
            payload.exclusiveMaximum === true ? "maxExclusive" : "maxInclusive",
            payload.maximum,
          );
          return low && high;
        }
        case "effect/schema/isMinLength":
          return facet("minLength", payload.minLength);
        case "effect/schema/isMaxLength":
          return facet("maxLength", payload.maxLength);
        default:
          return false;
      }
    })();
    if (!stated) unstated.push(check.annotations?.expected ?? "a check with no description");
  };
  (ast.checks ?? []).forEach(read);
  return { datatype, facets, oneOf: undefined, unstated };
};

/**
 * Numbers in the JSON Schema a model is given for a tool.
 *
 * @internal
 */

/** The strings Effect also writes a number as for JSON: `"Infinity"`, `"-Infinity"`, `"NaN"`. */
const isNumberString = (schema: unknown): boolean =>
  schema !== null &&
  typeof schema === "object" &&
  (schema as { type?: unknown }).type === "string" &&
  Array.isArray((schema as { enum?: unknown }).enum) &&
  (schema as { enum: ReadonlyArray<unknown> }).enum.includes("NaN");

const isNumber = (schema: unknown): boolean =>
  schema !== null && typeof schema === "object" && (schema as { type?: unknown }).type === "number";

/**
 * A JSON Schema with every number offered as a number only.
 *
 * A tool's arguments are decoded with its schema as it is, where a number
 * is a number. Offered the strings too, Claude sends `"2"` for `2`, which
 * does not decode: there the model is told a number is a number.
 */
export const plainNumbers = (schema: unknown): unknown => {
  if (Array.isArray(schema)) return schema.map(plainNumbers);
  if (schema === null || typeof schema !== "object") return schema;
  const record = schema as Readonly<Record<string, unknown>>;
  const anyOf = record.anyOf;
  if (Array.isArray(anyOf) && anyOf.some(isNumber) && anyOf.some(isNumberString)) {
    const kept = anyOf.filter((member) => !isNumberString(member)).map(plainNumbers);
    const { anyOf: _, ...rest } = record;
    return kept.length === 1 ? { ...rest, ...(kept[0] as object) } : { ...rest, anyOf: kept };
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, plainNumbers(value)]),
  );
};

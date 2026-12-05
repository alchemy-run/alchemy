import * as Schema from "effect/Schema";
import * as Domain from "../conformance/declared.ts";

export class Noted extends Domain.Event("Noted", { text: Schema.optionalKey(Schema.String) }) {}

/** A field of an input that is a declared class, taken before the code looks at it. */
export const textOf = (noted: Noted) => {
  const { text } = noted;
  return text ?? "none";
};

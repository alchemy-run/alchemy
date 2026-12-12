import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";

/** Props whose fields may each still be unresolved. */
export type InputObject<T extends object> = {
  [Key in keyof T]: Input<T[Key]>;
};

/**
 * Whether `news` is a props object (whose fields may still be unresolved)
 * rather than one unresolved value, so a `diff` can check each identity
 * field on its own: an unresolved ID is a new parent, a replacement.
 */
export const isInputObject = <T extends object>(
  value: Input<T>,
): value is InputObject<T> & Input<T> =>
  typeof value === "object" && value !== null && !Output.isOutput(value) && !Effect.isEffect(value);

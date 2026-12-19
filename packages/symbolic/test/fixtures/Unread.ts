import * as Schema from "effect/Schema";

export const Input = Schema.Struct({ a: Schema.Int });

/** A division compared with a fraction: JavaScript rounds it, and the prover does not read it. */
export const half = (input: typeof Input.Type) => input.a / 2 < 0.5;

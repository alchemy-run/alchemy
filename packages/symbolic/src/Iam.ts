import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ask, EngineError } from "./Engine.ts";

/** How a policy decides a request: it says nothing of it, allows it, or denies it. */
export const Outcome = Schema.Literals(["silent", "allow", "deny"]);
export type Outcome = typeof Outcome.Type;

/** A request two policies decide differently. */
export const Witness = Schema.Struct({
  action: Schema.String,
  resource: Schema.String,
  /** The actions with a policy variable in them that the request's action is taken to match. */
  actionMatches: Schema.Array(Schema.String),
  /** The resources with a policy variable in them that the request's resource is taken to match. */
  resourceMatches: Schema.Array(Schema.String),
  /** The conditions the request meets, each as its statement writes it. It meets no other. */
  holds: Schema.Array(Schema.String),
  left: Outcome,
  right: Outcome,
});
export type Witness = typeof Witness.Type;

/**
 * What comparing two policies found.
 *
 * - `equivalent`: no request is decided differently, whatever the conditions mean.
 * - `different`: `witness` is a request the two decide differently.
 * - `unknown`: a policy has something the engine does not read, or is too large to decide.
 */
export const Verdict = Schema.Union([
  Schema.Struct({ verdict: Schema.Literal("equivalent") }),
  Schema.Struct({ verdict: Schema.Literal("different"), witness: Witness }),
  Schema.Struct({ verdict: Schema.Literal("unknown"), reason: Schema.String }),
]);
export type Verdict = typeof Verdict.Type;

const Report = Schema.Struct({ iam: Verdict });

/**
 * Whether two AWS IAM policies decide every request the same: each denied by
 * one is denied by the other, each allowed by one is allowed by the other,
 * and each one says nothing of, the other says nothing of.
 *
 * A policy is a document (`{ Version, Statement }`) or its list of statements.
 * Actions and resources are compared as the patterns they are, `*` and `?`
 * included, by the native engine, which decides it exactly. A statement's
 * condition and principal are not interpreted: two statements share one only
 * where they write it the same.
 *
 * ```ts
 * const verdict = yield* Iam.compare(
 *   [
 *     { Effect: "Allow", Action: "s3:GetObject", Resource: "arn:aws:s3:::a/*" },
 *     { Effect: "Allow", Action: "s3:GetObject", Resource: "arn:aws:s3:::b/*" },
 *   ],
 *   [{ Effect: "Allow", Action: "s3:GetObject", Resource: ["arn:aws:s3:::a/*", "arn:aws:s3:::b/*"] }],
 * );
 * // { verdict: "equivalent" }
 * ```
 */
export const compare = (
  left: unknown,
  right: unknown,
  options: { readonly binary?: string } = {},
): Effect.Effect<Verdict, EngineError> =>
  ask(JSON.stringify({ iam: { left, right } }), options.binary).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Report)),
    Effect.map((report) => report.iam),
    Effect.catchTag("SchemaError", (error) =>
      Effect.fail(
        new EngineError({ reason: `its report is not one this reads: ${error.message}` }),
      ),
    ),
  );

import * as Data from "effect/Data";

/** A Convex function threw, or doesn't exist. Convex reports both as a 200. */
export class ConvexFunctionError extends Data.TaggedError("ConvexFunctionError")<{
  readonly message: string;
  /** The function that failed. */
  readonly path: string;
  /** The value of a `ConvexError` the function threw, if any. */
  readonly data?: unknown;
}> {}

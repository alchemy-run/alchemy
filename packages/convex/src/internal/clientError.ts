import { ConvexError } from "convex/values";
import type { FunctionError } from "../Api.ts";
import { ConvexFunctionError } from "../Errors.ts";

/** What a call from a browser fails with: the declared error, or anything else that went wrong. */
export type CallError<Reference> = FunctionError<Reference> | ConvexFunctionError;

/** The failure in what Convex's client rejected with, for the function at `path`. */
export const callError = <Reference>(path: string, cause: unknown): CallError<Reference> =>
  cause instanceof ConvexError
    ? cause.data
    : new ConvexFunctionError({
        path,
        message: cause instanceof Error ? cause.message : String(cause),
      });

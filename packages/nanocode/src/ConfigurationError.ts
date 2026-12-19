import * as Data from "effect/Data";

/** A Nanocode declaration that cannot deploy or run as written. */
export class ConfigurationError extends Data.TaggedError("ConfigurationError")<{
  readonly message: string;
}> {}

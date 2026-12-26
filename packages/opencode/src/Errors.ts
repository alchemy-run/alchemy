import * as Data from "effect/Data";

/**
 * An OpenCode operation failed: starting OpenCode, a call to it, or a
 * session's sandbox. `message` is OpenCode's or the platform's own text.
 */
export class OpenCodeError extends Data.TaggedError("OpenCodeError")<{
  readonly message: string;
  readonly cause?: unknown;
  /**
   * Set when OpenCode ran a prompt and it did not succeed: the model
   * `failed`, the prompt was `interrupted`, or the answer was `truncated`,
   * still past the model's output limit after OpenCode had it go on twice.
   */
  readonly outcome?: "failed" | "interrupted" | "truncated";
  /** What the model wrote of a `truncated` answer. */
  readonly text?: string;
}> {}

/** A tool or model named in a call is not on this harness. */
export class NotOnHarness extends Data.TaggedError("NotOnHarness")<{
  readonly kind: "tool" | "model";
  /** The name the call used. */
  readonly missing: string;
}> {}

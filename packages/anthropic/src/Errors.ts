import * as Data from "effect/Data";

/** The API answered in a way a lifecycle step cannot continue from (e.g. a resource vanished right after create). */
export class AnthropicUnexpectedResponse extends Data.TaggedError("Anthropic.UnexpectedResponse")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

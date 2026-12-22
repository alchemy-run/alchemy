import type { ConversationId } from "@earendil-works/pi-durable";
import * as Context from "effect/Context";

/** Which conversation something runs for. */
export interface ConversationInfo {
  readonly id: ConversationId;
  /** The name it was created or forked with. `undefined` for one without, such as the root. */
  readonly name: string | undefined;
}

/**
 * The conversation a hook, a section, a tool or a model request runs for. A
 * harness provides it to each, so a model's `LanguageModel` Layer or its
 * middleware can route or meter by conversation. `undefined` outside a
 * harness.
 *
 * **Example:** A hook that logs which conversation answered
 * ```typescript
 * afterResponse: Effect.fn(function* (answer) {
 *   const conversation = yield* Pi.CurrentConversation;
 *   yield* Effect.logInfo("Answered", { conversation: conversation?.name, usage: answer.usage });
 * }),
 * ```
 */
export const CurrentConversation = Context.Reference<ConversationInfo | undefined>(
  "Pi.CurrentConversation",
  { defaultValue: () => undefined },
);

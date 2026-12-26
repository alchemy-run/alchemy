import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Harness } from "./Harness.ts";

export interface InvokeHarnessRequest extends Omit<agentcore.InvokeHarnessRequest, "harnessArn"> {}

/**
 * Runs one turn of an agent declared as an `AWS.BedrockAgentCore.Harness`,
 * and streams what it says and does.
 *
 * Bind a {@link Harness} inside a function runtime to send it messages.
 * Requests with the same `runtimeSessionId` reach the same session, with
 * its conversation, its files and its shell. An invocation may also name
 * another model, system prompt or set of tools for that turn alone. The
 * host is granted `bedrock-agentcore:InvokeHarness` and
 * `bedrock-agentcore:InvokeAgentRuntime` on the harness, which the service
 * checks both of. Provide `AWS.BedrockAgentCore.InvokeHarnessHttp` on the
 * Function effect to implement the binding.
 *
 * A turn that fails after it started says so in the stream: read
 * `runtimeClientError`, `validationException` and `internalServerException`
 * beside the content events. A harness whose role may not read its own
 * memory, for one, answers 200 with a single `runtimeClientError`.
 *
 * ### Invoking a harness
 * **Example:** Send a message and read the reply
 * ```typescript
 * // init
 * const invoke = yield* AWS.BedrockAgentCore.InvokeHarness(support);
 *
 * // runtime
 * const response = yield* invoke({
 *   // A session id is at least 33 characters.
 *   runtimeSessionId: `support-${customerId}`.padEnd(33, "0"),
 *   messages: [{ role: "user", content: [{ text: Redacted.make("Why was I charged twice?") }] }],
 * });
 * const text = yield* response.stream.pipe(
 *   Stream.map((event) => {
 *     const delta = event.contentBlockDelta?.delta.text;
 *     return delta ? Redacted.value(delta) : "";
 *   }),
 *   Stream.mkString,
 * );
 * ```
 *
 * @binding
 */
export interface InvokeHarness extends Binding.Service<
  InvokeHarness,
  "AWS.BedrockAgentCore.InvokeHarness",
  <H extends Harness>(
    harness: H,
  ) => Effect.Effect<
    (
      request: InvokeHarnessRequest,
    ) => Effect.Effect<agentcore.InvokeHarnessResponse, agentcore.InvokeHarnessError>
  >
> {}
export const InvokeHarness = Binding.Service<InvokeHarness>("AWS.BedrockAgentCore.InvokeHarness");

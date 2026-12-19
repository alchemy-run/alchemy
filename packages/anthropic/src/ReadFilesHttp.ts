import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { makeReadFilesClient } from "./internal/FilesClient.ts";
import { ReadFiles } from "./ReadFiles.ts";

/**
 * HTTP implementation of {@link ReadFiles}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const files = yield* Anthropic.ReadFiles();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadFilesHttp))
 * ```
 *
 * @layer
 * @product Files
 * @provides Anthropic.ReadFiles
 */
export const ReadFilesHttp = Layer.succeed(
  ReadFiles,
  Effect.fn("Anthropic.ReadFiles")(function* () {
    const auth = yield* bindAnthropic;
    return makeReadFilesClient(auth);
  }),
);

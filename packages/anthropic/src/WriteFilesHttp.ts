import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { makeWriteFilesClient } from "./internal/FilesClient.ts";
import { WriteFiles } from "./WriteFiles.ts";

/**
 * HTTP implementation of {@link WriteFiles}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const files = yield* Anthropic.WriteFiles();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.WriteFilesHttp))
 * ```
 *
 * @layer
 * @product Files
 * @provides Anthropic.WriteFiles
 */
export const WriteFilesHttp = Layer.succeed(
  WriteFiles,
  Effect.fn("Anthropic.WriteFiles")(function* () {
    const auth = yield* bindAnthropic;
    return makeWriteFilesClient(auth);
  }),
);

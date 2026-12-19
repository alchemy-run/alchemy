import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { makeReadFilesClient, makeWriteFilesClient } from "./internal/FilesClient.ts";
import { ReadWriteFiles } from "./ReadWriteFiles.ts";

/**
 * HTTP implementation of {@link ReadWriteFiles}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const files = yield* Anthropic.ReadWriteFiles();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadWriteFilesHttp))
 * ```
 *
 * @layer
 * @product Files
 * @provides Anthropic.ReadWriteFiles
 */
export const ReadWriteFilesHttp = Layer.succeed(
  ReadWriteFiles,
  Effect.fn("Anthropic.ReadWriteFiles")(function* () {
    const auth = yield* bindAnthropic;
    return { ...makeReadFilesClient(auth), ...makeWriteFilesClient(auth) };
  }),
);

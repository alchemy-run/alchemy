import { readFile } from "@distilled.cloud/depot/sandboxes";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindString } from "../internal/bind-string.ts";
import { ReadFile, type ReadFileRequest } from "./ReadFile.ts";

/** HTTP implementation of the ReadFile binding. */
export const ReadFileHttp = Layer.effect(
  ReadFile,
  Effect.gen(function* () {
    const call = yield* readFile;
    return (sandboxId: string | Output<string, RuntimeContext>) =>
      bindString(sandboxId).pipe(
        Effect.map(
          (id) => (request: ReadFileRequest) =>
            Stream.unwrap(
              id.pipe(Effect.map((id) => call.stream({ ...request, sandbox: { id } }))),
            ),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

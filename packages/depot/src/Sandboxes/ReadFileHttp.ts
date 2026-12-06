import { readFile } from "@distilled.cloud/depot/sandboxes";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { ReadFile, type ReadFileRequest } from "./ReadFile.ts";

/** HTTP implementation of the ReadFile binding. */
export const ReadFileHttp = Layer.effect(
  ReadFile,
  Effect.gen(function* () {
    const call = yield* readFile;
    return (sandboxId: string) =>
      Effect.succeed((request: ReadFileRequest) =>
        call.stream({ ...request, sandbox: { id: sandboxId } }),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

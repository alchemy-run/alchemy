import { streamSandboxLogs } from "@distilled.cloud/depot/sandboxes";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { StreamSandboxLogs, type StreamSandboxLogsRequest } from "./StreamSandboxLogs.ts";

/** HTTP implementation of the StreamSandboxLogs binding. */
export const StreamSandboxLogsHttp = Layer.effect(
  StreamSandboxLogs,
  Effect.gen(function* () {
    const call = yield* streamSandboxLogs;
    return (sandboxId: string) =>
      Effect.succeed((request: StreamSandboxLogsRequest) =>
        call.stream({ ...request, sandbox: { id: sandboxId } }),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

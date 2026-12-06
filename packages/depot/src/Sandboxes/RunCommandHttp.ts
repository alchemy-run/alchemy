import { runCommand } from "@distilled.cloud/depot/sandboxes";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { RunCommand, type RunCommandRequest } from "./RunCommand.ts";

/** HTTP implementation of the sandbox command binding. */
export const RunCommandHttp = Layer.effect(
  RunCommand,
  Effect.gen(function* () {
    const run = yield* runCommand;
    return (sandboxId: string) =>
      Effect.succeed((request: RunCommandRequest) =>
        Stream.unwrap(
          RuntimeContext.pipe(Effect.as(run.stream({ ...request, sandbox: { id: sandboxId } }))),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

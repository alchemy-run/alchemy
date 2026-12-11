import { runCommand } from "@distilled.cloud/depot/sandboxes";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindString } from "../internal/bind-string.ts";
import { RunCommand, type RunCommandRequest } from "./RunCommand.ts";

/** HTTP implementation of the sandbox command binding. */
export const RunCommandHttp = Layer.effect(
  RunCommand,
  Effect.gen(function* () {
    const run = yield* runCommand;
    return (sandboxId: string | Output<string, RuntimeContext>) =>
      bindString(sandboxId).pipe(
        Effect.map(
          (id) => (request: RunCommandRequest) =>
            Stream.unwrap(id.pipe(Effect.map((id) => run.stream({ ...request, sandbox: { id } })))),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

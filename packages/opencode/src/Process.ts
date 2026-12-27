import {
  EngineTurnCancelled,
  type EngineTurnError,
  EngineTurnFailed,
  HarnessError,
  makeHarness,
  memoryValues,
  type Engine,
  type EngineSession,
  type Harness as AiHarness,
  type Reply as AiReply,
  type SendOptions,
  type SessionEvent,
} from "@alchemy.run/ai/Harness";
import type { AnyModel } from "@alchemy.run/ai/Model";
import { storedAs } from "@alchemy.run/ai/Process";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { NotOnHarness, OpenCodeError } from "./Errors.ts";
import { Harness, type AssistantMessage, type Reply } from "./Harness.ts";
import { stopOfFinish } from "./Live.ts";
import { Storage } from "./Storage.ts";
import type { Enabled, Listed, ToolRef } from "./Tool.ts";

const failed = (error: OpenCodeError | NotOnHarness) =>
  new HarnessError({
    message:
      error._tag === "NotOnHarness"
        ? `The ${error.kind} ${error.missing} is not one this process mentions.`
        : error.message,
    cause: error,
  });

/** A prompt OpenCode did not answer in full: the part of an answer it has, or how it failed. */
const unanswered = (
  error: OpenCodeError | NotOnHarness,
): Effect.Effect<AiReply, EngineTurnError | HarnessError> => {
  if (error._tag === "NotOnHarness" || error.outcome === undefined) {
    return error.pipe(failed, Effect.fail);
  }
  // A cut-off answer is still an answer.
  if (error.outcome === "truncated") {
    return Effect.succeed({ text: error.text ?? "", stopReason: "max_tokens" });
  }
  return Effect.fail(
    error.outcome === "interrupted"
      ? new EngineTurnCancelled({ message: error.message })
      : new EngineTurnFailed({ message: error.message }),
  );
};

/** How the last step of an answer ended. */
const stopOf = (reply: Reply) => {
  const last = reply.messages.findLast((message) => message.type === "assistant");
  return stopOfFinish((last as AssistantMessage | undefined)?.finish);
};

/**
 * Runs processes on OpenCode: provides `AI.Harness`. OpenCode runs in the
 * instance that hosts the processes, on its `OpenCode.Storage`; each
 * session of a process is one OpenCode session.
 *
 * **Example:** Processes on OpenCode in a Durable Object
 * ```typescript
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(
 *       OpenCode.HarnessLive,
 *       OpenCodeCloudflare.DurableObjectStorage,
 *       OpenCode.CodingTools,
 *       AI.DefaultModel(Smart),
 *       SmartLive,
 *     ),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides AI.Harness
 */
export const HarnessLive: Layer.Layer<AiHarness, never, Storage> = makeHarness<Storage>(
  "opencode",
  (options) =>
    Storage.pipe(
      Effect.flatMap((storage) => storage.instance),
      Effect.flatMap((storage) => {
        const values = storage.values ?? memoryValues();
        return Effect.map(
          Harness({
            models: options.models as ReadonlyArray<AnyModel>,
            tools: options.tools as ReadonlyArray<Listed>,
            // A model's middleware is answered with what each round's session acts as.
            acting: (session) => storedAs(values, session),
            // The same values give each tool call its session's state.
            values,
            grants: options.grants,
          }),
          (harness): Engine => ({
            values,
            toolName: (tool) => harness.toolName(tool as ToolRef),
            session: (name, session): EngineSession => {
              const opencode = harness.session(name);
              const exists = Effect.mapError(opencode.exists, failed);
              /** A new session starts on the process's model; a started one keeps its own. */
              const optionsOf = (sent: SendOptions | undefined) =>
                Effect.map(exists, (started) => {
                  const model = sent?.model ?? (started ? undefined : session.model);
                  return {
                    tools: session.tools as ReadonlyArray<Enabled>,
                    instructions: session.instructions,
                    ...(model === undefined ? {} : { model }),
                    // OpenCode's message ids are one space for every session of
                    // an instance, so a request's id is scoped to its session.
                    ...(sent?.requestId === undefined
                      ? {}
                      : { requestId: `${name}/${sent.requestId}` }),
                  };
                });
              const whenStarted = <A>(effect: Effect.Effect<A, OpenCodeError, any>, otherwise: A) =>
                Effect.flatMap(exists, (started) =>
                  started ? Effect.mapError(effect, failed) : Effect.succeed(otherwise),
                );
              return {
                exists,
                open: (opened) =>
                  Effect.mapError(opencode.open(opened?.model ?? session.model), failed),
                send: (text, sent) =>
                  Effect.flatMap(optionsOf(sent), (options) =>
                    Effect.mapError(opencode.submit(text, options), failed),
                  ),
                steer: (text, sent) =>
                  Effect.flatMap(optionsOf(sent), (options) =>
                    Effect.mapError(
                      opencode.submit(text, { ...options, delivery: "steer" }),
                      failed,
                    ),
                  ),
                withdraw: (id) => whenStarted(opencode.withdraw(id), undefined),
                prompt: (text, sent) =>
                  Effect.flatMap(optionsOf(sent), (options) =>
                    opencode.prompt(text, options).pipe(
                      Effect.map((reply) => ({ text: reply.text, stopReason: stopOf(reply) })),
                      Effect.catch(unanswered),
                    ),
                  ),
                interrupt: whenStarted(opencode.abort, undefined),
                events: (options) =>
                  exists.pipe(
                    Effect.map((started) =>
                      started
                        ? Stream.mapError(opencode.events(options), failed)
                        : Stream.make<[SessionEvent, SessionEvent]>(
                            { type: "status", status: "idle", queued: [] },
                            { type: "live", text: "", tools: [] },
                          ),
                    ),
                    Stream.unwrap,
                  ),
                state: whenStarted(opencode.status, { status: "idle", queued: [] }),
                history: (options) => whenStarted(opencode.history(options), { items: [] }),
                delete: Effect.mapError(opencode.delete, failed),
              };
            },
          }),
        );
      }),
    ),
);

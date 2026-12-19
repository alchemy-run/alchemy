/**
 * The Effect client over workerd's native queue producer binding, shared by
 * every engine whose Workers run on workerd. An engine supplies the
 * binding's name in `env`; nothing here knows where the queue lives.
 *
 * @internal
 */
import type * as runtime from "@cloudflare/workers-types";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { RuntimeContext } from "../../RuntimeContext.ts";

export interface SendOptions {
  contentType?: "json" | "text";
}

/** A single message handed to {@link WriteQueueClient.sendBatch}. */
export interface SendMessage {
  body: unknown;
  contentType?: "json" | "text";
}

export class SendError extends Data.TaggedError("SendError")<{
  message: string;
  cause?: unknown;
}> {}

export interface WriteQueueClient {
  raw: Effect.Effect<runtime.Queue<unknown>, never, RuntimeContext>;
  send(body: unknown, options?: SendOptions): Effect.Effect<void, SendError, RuntimeContext>;
  sendBatch(messages: ReadonlyArray<SendMessage>): Effect.Effect<void, SendError, RuntimeContext>;
}

/** Primitives shared by the Worker-binding producer clients. */
export const makeQueueHelpers = (env: Record<string, any>, name: string) => {
  const raw = Effect.sync(() => (env as Record<string, runtime.Queue<unknown>>)[name]!);

  const tryPromise = <T>(fn: () => Promise<T>): Effect.Effect<T, SendError> =>
    Effect.tryPromise({
      try: fn,
      catch: (error: any) =>
        new SendError({
          message: error?.message ?? "Unknown queue error",
          cause: error,
        }),
    });

  const use = <T>(fn: (raw: runtime.Queue<unknown>) => Promise<T>): Effect.Effect<T, SendError> =>
    raw.pipe(Effect.flatMap((raw) => tryPromise(() => fn(raw))));

  return { raw, use, tryPromise };
};

/** Build the producer client over a native Worker queue binding. */
export const makeWriteQueueClient = ({
  raw,
  use,
}: ReturnType<typeof makeQueueHelpers>): WriteQueueClient => ({
  raw,
  send: (body: unknown, options?: SendOptions) => use((q) => q.send(body, options)),
  sendBatch: (messages: ReadonlyArray<SendMessage>) =>
    use((q) =>
      q.sendBatch(
        messages.map((m) => ({
          body: m.body,
          ...(m.contentType ? { contentType: m.contentType } : {}),
        })),
      ),
    ),
});

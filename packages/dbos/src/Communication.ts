import {
  DBOS,
  type GetEventOptions,
  type ReadStreamOptions,
  type RecvOptions,
} from "@dbos-inc/dbos-sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Client, type TransactionClient } from "./Client.ts";

// Workflow calls must go through the worker so DBOS records them for replay.
// Outside a workflow a producer can use a Client without launching DBOS.
const transport = Effect.gen(function* () {
  if (DBOS.isWithinWorkflow()) return DBOS;
  return Option.getOrElse(yield* Effect.serviceOption(Client), () => DBOS);
});

// The SDK uses null for timeouts. Wrap the payload so a nullable value is
// distinguishable from a timeout, including when it is read on replay.
const mailbox = <A>(schema: Schema.Codec<A, unknown>) => {
  const codec = Schema.toCodecJson(Schema.Struct({ value: schema }));
  const decode = Schema.decodeUnknownEffect(codec);
  return {
    encode: (value: A) => Schema.encodeEffect(codec)({ value }),
    read: (get: () => Promise<unknown>) =>
      Effect.tryPromise(get).pipe(
        Effect.flatMap((wire) =>
          wire === null
            ? Effect.succeed(Option.none<A>())
            : decode(wire).pipe(Effect.map(({ value }) => Option.some(value))),
        ),
      ),
  };
};

/** Address messages to one workflow. Each receive consumes the next message on this topic. */
export const Topic = <A>(name: string, schema: Schema.Codec<A, unknown>) => {
  const { encode, read } = mailbox(schema);
  return {
    send: Effect.fn(function* (workflowID: string, value: A, idempotencyKey?: string) {
      const sender = yield* transport;
      const message = yield* encode(value);
      yield* Effect.tryPromise(() => sender.send(workflowID, message, name, idempotencyKey));
    }),
    sendInTransaction: (
      tx: TransactionClient,
      workflowID: string,
      value: A,
      idempotencyKey?: string,
    ) =>
      Client.use((client) =>
        encode(value).pipe(
          Effect.flatMap((message) =>
            Effect.tryPromise(() =>
              client.sendInTransaction(tx, workflowID, message, name, idempotencyKey),
            ),
          ),
        ),
      ),
    receive: (options?: RecvOptions) => read(() => DBOS.recv(name, options)),
  };
};

/** Publish the latest value for any number of readers. Reading does not consume the event. */
export const Event = <A>(key: string, schema: Schema.Codec<A, unknown>) => {
  const { encode, read } = mailbox(schema);
  return {
    set: (value: A) =>
      encode(value).pipe(
        Effect.flatMap((event) => Effect.tryPromise(() => DBOS.setEvent(key, event))),
      ),
    get: (workflowID: string, options?: GetEventOptions) =>
      transport.pipe(
        Effect.flatMap((reader) => read(() => reader.getEvent(workflowID, key, options))),
      ),
  };
};

/** An append-only stream. To reconnect, pass the zero-based offset of the next item. */
export const DurableStream = <A>(key: string, schema: Schema.Codec<A, unknown>) => {
  const codec = Schema.toCodecJson(schema);
  const encode = Schema.encodeEffect(codec);
  return {
    write: (value: A) =>
      encode(value).pipe(
        Effect.flatMap((item) => Effect.tryPromise(() => DBOS.writeStream(key, item))),
      ),
    close: Effect.tryPromise(() => DBOS.closeStream(key)),
    read: (workflowID: string, options?: ReadStreamOptions) =>
      Stream.unwrap(
        Effect.map(transport, (reader) =>
          Stream.fromAsyncIterable(
            reader.readStream(workflowID, key, options),
            (error) => new Cause.UnknownError(error),
          ).pipe(Stream.mapEffect((value) => Schema.decodeUnknownEffect(codec)(value))),
        ),
      ),
  };
};

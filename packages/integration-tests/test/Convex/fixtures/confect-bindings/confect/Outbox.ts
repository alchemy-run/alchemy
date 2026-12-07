import * as AWS from "@alchemy.run/aws";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export const Queue = AWS.SQS.Queue("Outbox");

/** Publishes a message to the outbox queue. */
export class Outbox extends Context.Service<
  Outbox,
  { readonly publish: (body: string) => Effect.Effect<string> }
>()("fixture/Outbox") {}

// Binding the queue: at deploy, Convex.Functions creates an IAM user and role
// allowed to send to it, and sets their key on the deployment. The `Config`
// it reads at deploy is set there too.
export const OutboxLive = Layer.effect(
  Outbox,
  Effect.gen(function* () {
    const send = yield* AWS.SQS.SendMessage(Queue);
    const tag = yield* Config.String("OUTBOX_TAG");
    return {
      publish: (body) =>
        send({ MessageBody: `${tag}: ${body}` }).pipe(
          Effect.map((sent) => sent.MessageId ?? ""),
          Effect.orDie,
        ),
    };
  }),
).pipe(Layer.provide(AWS.SQS.SendMessageHttp), Layer.orDie);

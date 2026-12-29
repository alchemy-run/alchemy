import * as TimingSafeEqualNode from "@distilled.cloud/core/timing-safe-equal-node";
import { Webhooks } from "@distilled.cloud/polar";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { isRedactedMarker, RuntimeContext } from "alchemy/RuntimeContext";
import { WebhookHost } from "alchemy/WebhookHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import {
  EventSource,
  webhookPath,
  webhookSecretEnvName,
  type ConsumeEventsProps,
  type EventSourceService,
} from "./ConsumeEvents.ts";
import { WebhookEndpoint } from "./WebhookEndpoint.ts";

/**
 * {@link consumeEvents} on any `WebhookHost`, such as a Cloudflare Worker.
 *
 * At deploy it creates a {@link WebhookEndpoint} at the host's URL and binds
 * the endpoint's signing secret into the host. At runtime it claims POSTs to
 * the path, verifies the signature, and runs the handler once per event.
 *
 * @layer
 * @product Webhook
 * @provides Polar.EventSource
 */
export const ConsumeEventsLive = Layer.effect(
  EventSource,
  Effect.gen(function* () {
    const host = yield* WebhookHost;

    return Effect.fn(function* (
      id: string,
      props: ConsumeEventsProps,
      process: (event: Webhooks.PolarWebhookEvent) => Effect.Effect<void, never, never>,
    ) {
      const runtime = yield* RuntimeContext;
      const path = webhookPath(props.path);

      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* Namespace.push(
          host.LogicalId,
          Effect.gen(function* () {
            // Polar only delivers to public URLs; under `alchemy dev` the host
            // is on localhost.
            const context = yield* Effect.serviceOption(AlchemyContext);
            if (Option.isSome(context) && context.value.dev) {
              yield* Effect.logWarning(
                `Polar.consumeEvents: no webhook for ${path} under alchemy dev; Polar only delivers to public URLs, so deploy to receive events.`,
              );
              return;
            }
            const endpoint = yield* WebhookEndpoint(id, {
              url: Output.interpolate`${host.url}${path}`,
              events: [...props.events],
            });
            // A binding, not a prop: the endpoint depends on the host's URL.
            yield* host.bind(`polar-webhook:${path}`, {
              env: { [webhookSecretEnvName(path)]: endpoint.secret },
            });
          }),
        );
      }

      const secret = runtime.get<unknown>(webhookSecretEnvName(path));
      const subscribed = new Set<string>(props.events);
      yield* host.route(path, (request) =>
        Effect.gen(function* () {
          if (request.method !== "POST") {
            return new Response("method not allowed", { status: 405 });
          }
          const resolved = asSecret(yield* secret);
          if (resolved === undefined) {
            return new Response("webhook secret missing", { status: 500 });
          }
          const payload = yield* Effect.promise(() => request.text());
          const event = yield* Webhooks.verifyEvent({
            payload,
            headers: {
              "webhook-id": request.headers.get("webhook-id"),
              "webhook-timestamp": request.headers.get("webhook-timestamp"),
              "webhook-signature": request.headers.get("webhook-signature"),
            },
            secret: resolved,
          }).pipe(
            Effect.catchTag(
              ["PolarWebhookSignatureError", "PolarWebhookPayloadParseError"],
              () => Effect.undefined,
            ),
            Effect.provide(TimingSafeEqualNode.layer),
          );
          if (event === undefined) {
            return new Response("invalid signature", { status: 401 });
          }
          if (subscribed.has(event.type)) yield* process(event);
          return new Response(null, { status: 202 });
        }),
      );
    }) as EventSourceService;
  }),
);

const asSecret = (raw: unknown): Redacted.Redacted<string> | undefined => {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (Redacted.isRedacted(raw)) {
    const value = Redacted.value(raw);
    return typeof value === "string" && value.length > 0
      ? (raw as Redacted.Redacted<string>)
      : undefined;
  }
  if (isRedactedMarker(raw) && typeof raw.value === "string") {
    return raw.value.length > 0 ? Redacted.make(raw.value) : undefined;
  }
  return typeof raw === "string" ? Redacted.make(raw) : undefined;
};

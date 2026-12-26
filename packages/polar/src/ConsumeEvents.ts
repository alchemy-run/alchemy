import type { WebhookEventType } from "@distilled.cloud/polar";
import type { PolarWebhookEvent } from "@distilled.cloud/polar/Webhooks";
import type { HandlerRequirements } from "alchemy/Runtime/HandlerRequirements";
import { sanitizeKey, type RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export type { PolarWebhookEvent } from "@distilled.cloud/polar/Webhooks";

export interface ConsumeEventsProps<E extends readonly WebhookEventType[] = WebhookEventType[]> {
  /** The events to receive, e.g. `["order.paid", "subscription.canceled"]`. */
  events: E;
  /**
   * Path on the host that receives deliveries.
   * @default "/webhooks/polar"
   */
  path?: string;
}

/** A delivered event whose `type` is one of the subscribed `E`. */
export type SelectedPolarEvent<E extends readonly WebhookEventType[]> = PolarWebhookEvent & {
  readonly type: E[number];
};

export const webhookPath = (path?: string): string => path ?? "/webhooks/polar";

export const webhookSecretEnvName = (path?: string): string =>
  `POLAR_WEBHOOK_SECRET_${webhookPath(path).replaceAll(/[^a-zA-Z0-9]/g, "_")}`;

/** Logical id of the endpoint {@link consumeEvents} creates, derived from the path. */
export const webhookEndpointLogicalId = (path?: string): string =>
  `PolarWebhook${sanitizeKey(webhookPath(path))}`;

export type EventSourceService = <E extends readonly WebhookEventType[], Req = never>(
  id: string,
  props: ConsumeEventsProps<E>,
  process: (event: SelectedPolarEvent<E>) => Effect.Effect<void, never, Req>,
) => Effect.Effect<void, never, HandlerRequirements<Req>>;

/** The webhook event source a host provides with `Polar.ConsumeEventsLive`. */
export class EventSource extends Context.Service<EventSource, EventSourceService>()(
  "Polar.EventSource",
) {}

/**
 * Receive Polar webhook events on the host: orders paid, subscriptions
 * started or canceled, customers' entitlements changing.
 *
 * `consumeEvents` creates the {@link WebhookEndpoint} for you, pointed at
 * the host's URL and `path`, binds the endpoint's signing secret into the
 * host, and checks every delivery's Standard Webhooks signature before the
 * handler runs. A delivery with a bad signature gets a 401 and never reaches
 * the handler. Polar retries a delivery the handler fails, so make the
 * handler idempotent (dedupe on `event.event_id`).
 *
 * Provide `Polar.ConsumeEventsLive` on the host's Effect, such as a
 * Cloudflare Worker. Under `alchemy dev` the host isn't public, so no
 * endpoint is created.
 *
 * ### Handling events
 * **Example:** Provision an account when an order is paid
 * ```typescript
 * yield* Polar.consumeEvents(
 *   { events: ["order.paid", "subscription.canceled"] },
 *   Effect.fn(function* (event) {
 *     if (event.type === "order.paid") {
 *       // event.data is the Order
 *     }
 *   }),
 * );
 * ```
 *
 * @binding
 * @product Webhook
 */
export function consumeEvents<const E extends readonly WebhookEventType[], Req = never>(
  props: ConsumeEventsProps<E>,
  process: (event: SelectedPolarEvent<E>) => Effect.Effect<void, never, Req | RuntimeContext>,
): Effect.Effect<void, never, EventSource | HandlerRequirements<Req>>;
export function consumeEvents<const E extends readonly WebhookEventType[], Req = never>(
  id: string,
  props: ConsumeEventsProps<E>,
  process: (event: SelectedPolarEvent<E>) => Effect.Effect<void, never, Req | RuntimeContext>,
): Effect.Effect<void, never, EventSource | HandlerRequirements<Req>>;
export function consumeEvents<Req = never>(
  idOrProps: string | ConsumeEventsProps,
  propsOrProcess:
    | ConsumeEventsProps
    | ((event: PolarWebhookEvent) => Effect.Effect<void, never, Req>),
  maybeProcess?: (event: PolarWebhookEvent) => Effect.Effect<void, never, Req>,
): Effect.Effect<void, never, EventSource | HandlerRequirements<Req>> {
  const [id, props, process] =
    typeof idOrProps === "string"
      ? [
          idOrProps,
          propsOrProcess as ConsumeEventsProps,
          maybeProcess as (event: PolarWebhookEvent) => Effect.Effect<void, never, Req>,
        ]
      : [
          undefined,
          idOrProps,
          propsOrProcess as (event: PolarWebhookEvent) => Effect.Effect<void, never, Req>,
        ];
  return EventSource.use((source) =>
    source(id ?? webhookEndpointLogicalId(props.path), props, process),
  );
}

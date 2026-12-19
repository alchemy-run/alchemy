import type * as SipWebhooks from "@distilled.cloud/cloudflare/SipWebhooks";
import { sanitizeKey, type RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { SipConfig } from "./SipConfig.ts";

/** The call events Cloudflare sends for a dial-in address. */
export type SipEventType = SipWebhooks.SipEventType;

/**
 * A call event, verified against the address's signing secret. `id`
 * identifies the event across redeliveries, and `callId` follows one call
 * across events. Events carry no caller address or audio track: read those
 * with `Cloudflare.Calls.ControlSipCalls`.
 */
export type SipEvent = SipWebhooks.SipEvent;

export interface ConsumeSipEventsProps {
  /**
   * Path on the host that Cloudflare delivers to. Defaults to a deterministic
   * per-address path, so deliveries don't collide with your application
   * routes.
   */
  path?: string;
}

/**
 * Receive the call events of a {@link SipConfig | dial-in address} on the
 * host: `sip.incoming_call` while the phone rings, `sip.call_connected`, and
 * `sip.call_ended`.
 *
 * It points the address's webhook at the host and gives both a generated
 * signing secret, so declare the address without `webhook`. Each delivery is
 * verified before the handler runs. Cloudflare can deliver an event more
 * than once: deduplicate by `event.id` when the handler isn't idempotent.
 *
 * Under `alchemy dev` the host is on localhost, which Cloudflare can't
 * reach: the address isn't pointed at it, and no calls arrive until you
 * deploy.
 *
 * The handler's failure answers `500`, and Cloudflare redelivers (up to
 * three attempts within 20 seconds). Receiving `sip.incoming_call` does not
 * answer the phone: accept or reject the call with
 * `Cloudflare.Calls.ControlSipCalls` within 30 seconds.
 *
 * ### Receiving Call Events
 * **Example:** Answer incoming calls
 * ```typescript
 * const sip = yield* Cloudflare.Calls.ControlSipCalls(yield* PhoneApp);
 *
 * yield* Cloudflare.Calls.consumeSipEvents(yield* Line, (event) =>
 *   Effect.gen(function* () {
 *     if (event.type === "sip.incoming_call") {
 *       yield* sip.accept(event.callId);
 *     }
 *   }).pipe(Effect.orDie),
 * );
 * ```
 *
 * **Example:** Route by the dialed destination
 * ```typescript
 * // The provider dials `<sipUri>;destination=support`.
 * yield* Cloudflare.Calls.consumeSipEvents(yield* Line, (event) =>
 *   Effect.gen(function* () {
 *     if (event.type !== "sip.incoming_call") return;
 *     if (event.destination === "support") {
 *       yield* sip.accept(event.callId);
 *     } else {
 *       yield* sip.reject(event.callId, { statusCode: 404, reason: "Not Found" });
 *     }
 *   }).pipe(Effect.orDie),
 * );
 * ```
 *
 * @see https://developers.cloudflare.com/realtime/sfu/features/sip/webhooks/
 *
 * @binding
 * @product Calls
 * @category Media
 */
export function consumeSipEvents<Req = never>(
  line: SipConfig,
  process: (event: SipEvent) => Effect.Effect<void, never, Req | RuntimeContext>,
): Effect.Effect<void, never, SipEventSource>;
export function consumeSipEvents<Req = never>(
  line: SipConfig,
  props: ConsumeSipEventsProps,
  process: (event: SipEvent) => Effect.Effect<void, never, Req | RuntimeContext>,
): Effect.Effect<void, never, SipEventSource>;
export function consumeSipEvents(
  line: SipConfig,
  propsOrProcess: ConsumeSipEventsProps | ((event: SipEvent) => Effect.Effect<void, never, any>),
  maybeProcess?: (event: SipEvent) => Effect.Effect<void, never, any>,
): Effect.Effect<void, never, SipEventSource> {
  const [props, process] =
    typeof propsOrProcess === "function" ? [{}, propsOrProcess] : [propsOrProcess, maybeProcess!];
  return SipEventSource.use((source) => source(line, props, process));
}

export type SipEventSourceService = <Req = never>(
  line: SipConfig,
  props: ConsumeSipEventsProps,
  process: (event: SipEvent) => Effect.Effect<void, never, Req>,
) => Effect.Effect<void, never, never>;

/**
 * The service behind {@link consumeSipEvents}. Provide
 * `Cloudflare.Calls.SipEventSourceLive`.
 */
export class SipEventSource extends Context.Service<SipEventSource, SipEventSourceService>()(
  "Cloudflare.Calls.SipEventSource",
) {}

/** The path on the host that receives an address's events. */
export const sipEventsPath = (
  line: Pick<SipConfig, "LogicalId">,
  props: Pick<ConsumeSipEventsProps, "path"> = {},
): string => props.path ?? `/__alchemy/cloudflare/sip/${encodeURIComponent(line.LogicalId)}`;

/** The host environment variable that holds an address's signing secret. */
export const sipSigningSecretEnvName = (line: Pick<SipConfig, "LogicalId">): string =>
  `ALCHEMY_CLOUDFLARE_SIP_SIGNING_SECRET_${sanitizeKey(line.LogicalId)}`;

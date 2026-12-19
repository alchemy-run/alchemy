import type * as calls from "@distilled.cloud/cloudflare/realtime";
import * as Binding from "alchemy/Binding";
import type { Input } from "alchemy/Input";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { App } from "./App.ts";

/**
 * Answer and control the phone calls that dial in to a Realtime SFU
 * {@link App} over SIP.
 *
 * `ControlSipCalls` is a single identifier that is simultaneously the
 * binding's Context tag, its type, and the callable:
 * `yield* Cloudflare.Calls.ControlSipCalls(app)`. Binding it gives the host
 * the app's secret and returns a {@link SipCallsClient}.
 *
 * Calls arrive as events on a dial-in address
 * (`Cloudflare.Calls.consumeSipEvents`). Receiving an event does not answer
 * the phone: `accept` or `reject` the call within 30 seconds.
 *
 * ### Answering Calls
 * **Example:** Answer every call
 * ```typescript
 * export default class Phone extends Cloudflare.Worker<Phone>()(
 *   "Phone",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sip = yield* Cloudflare.Calls.ControlSipCalls(yield* PhoneApp);
 *
 *     yield* Cloudflare.Calls.consumeSipEvents(yield* Line, (event) =>
 *       Effect.gen(function* () {
 *         if (event.type !== "sip.incoming_call") return;
 *         const call = yield* sip.accept(event.callId);
 *         // call.callsIngress is the caller's audio track in the SFU app
 *       }).pipe(Effect.orDie),
 *     );
 *
 *     return { fetch: Effect.succeed(HttpServerResponse.text("ok")) };
 *   }).pipe(
 *     Effect.provide(
 *       Layer.mergeAll(
 *         Cloudflare.Calls.ControlSipCallsHttp,
 *         Cloudflare.Calls.SipEventSourceLive,
 *       ),
 *     ),
 *   ),
 * ) {}
 * ```
 *
 * **Example:** Decline a call
 * ```typescript
 * yield* sip.reject(event.callId, { statusCode: 486, reason: "Busy Here" });
 * ```
 *
 * ### Choosing What the Caller Hears
 * **Example:** Answer with a published microphone
 * ```typescript
 * yield* sip.accept(event.callId, {
 *   inputs: [{ sessionId: publisherSessionId, trackName: "mic" }],
 * });
 * ```
 *
 * **Example:** Replace the mix during the call
 * ```typescript
 * // The mix is replaced, not added to: list every track the caller hears.
 * yield* sip.mix(callId, {
 *   requestId: "add-second-speaker-1",
 *   inputs: [
 *     { sessionId: firstSessionId, trackName: "mic" },
 *     { sessionId: secondSessionId, trackName: "mic" },
 *   ],
 * });
 * ```
 *
 * ### Reading and Ending Calls
 * **Example:** Find the caller and their audio track
 * ```typescript
 * const call = yield* sip.get(callId);
 * // call.sipFrom, call.status, call.callsIngress
 * ```
 *
 * **Example:** Hang up
 * ```typescript
 * yield* sip.terminate(callId, "agent_hangup");
 * ```
 *
 * @see https://developers.cloudflare.com/realtime/sfu/features/sip/api/
 *
 * @binding
 * @product Calls
 * @category Media
 */
export interface ControlSipCalls extends Binding.Service<
  ControlSipCalls,
  "Cloudflare.Calls.ControlSipCalls",
  (app: App) => Effect.Effect<SipCallsClient>
> {
  <Req = never>(
    app: Input<App> | Effect.Effect<App, never, Req>,
  ): Effect.Effect<SipCallsClient, never, ControlSipCalls | Req>;
}

export const ControlSipCalls = Binding.Service<ControlSipCalls>("Cloudflare.Calls.ControlSipCalls");

/** The state of a call, as every call control operation returns it. */
export type SipCall = calls.GetSipCallResponse;

/** A published audio track in the SFU app. */
export type SipTrack = calls.SipTrack;

/**
 * Runtime client for the SIP calls of one Realtime SFU app.
 */
export interface SipCallsClient {
  /**
   * Read a call's state: its status, the caller's and dialed addresses, and
   * `callsIngress`, the caller's audio track once connected.
   */
  get(callId: string): Effect.Effect<SipCall, calls.GetSipCallError, RuntimeContext>;
  /**
   * Answer a pending call. Without `inputs` the caller hears silence.
   */
  accept(
    callId: string,
    options?: {
      /** The tracks the caller hears as soon as the call connects. */
      inputs?: ReadonlyArray<SipTrack>;
    },
  ): Effect.Effect<SipCall, calls.AcceptSipCallError, RuntimeContext>;
  /**
   * Decline a pending call with a SIP status code (400 to 699) and reason.
   */
  reject(
    callId: string,
    options: { statusCode: number; reason: string },
  ): Effect.Effect<SipCall, calls.RejectSipCallError, RuntimeContext>;
  /**
   * Replace the whole audio mix of a connected call. Use a new `requestId`
   * for each change; retry a timeout with the same `requestId` and inputs.
   * An empty `inputs` is silence.
   */
  mix(
    callId: string,
    options: { requestId: string; inputs: ReadonlyArray<SipTrack> },
  ): Effect.Effect<SipCall, calls.UpdateSipCallMixError, RuntimeContext>;
  /**
   * Hang up an accepted or connected call. A pending call is rejected
   * instead.
   */
  terminate(
    callId: string,
    reason: string,
  ): Effect.Effect<SipCall, calls.TerminateSipCallError, RuntimeContext>;
}

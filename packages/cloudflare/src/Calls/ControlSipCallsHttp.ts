import * as calls from "@distilled.cloud/cloudflare/realtime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { authorizeWith } from "../HttpClientUtils.ts";
import type { App } from "./App.ts";
import { ControlSipCalls, type SipCallsClient } from "./ControlSipCalls.ts";

/**
 * Implementation of {@link ControlSipCalls} over the Realtime SFU's HTTPS
 * API (`https://rtc.live.cloudflare.com/v1/apps/{appId}/sip`), usable from
 * any host.
 *
 * The SIP API authenticates with the app's own secret, not a Cloudflare API
 * token, and Cloudflare issues no narrower credential for it: the secret
 * also authorizes the app's sessions and tracks. It is bound into the host
 * as a secret.
 *
 * ### Providing the Layer
 * **Example:** Control calls from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const sip = yield* Cloudflare.Calls.ControlSipCalls(yield* PhoneApp);
 *   // ...
 * }).pipe(Effect.provide(Cloudflare.Calls.ControlSipCallsHttp));
 * ```
 *
 * @layer
 * @provides Cloudflare.Calls.ControlSipCalls
 * @product Calls
 * @category Media
 */
export const ControlSipCallsHttp = Layer.effect(
  ControlSipCalls,
  Effect.sync(() =>
    Effect.fn(function* (app: App) {
      const appId = yield* app.appId;
      const authorize = authorizeWith({ value: yield* app.secret });
      const mixConfig = (inputs: ReadonlyArray<calls.SipTrack>) => ({ inputs: [...inputs] });
      const call = <A, E, R>(use: (appId: string) => Effect.Effect<A, E, R>) =>
        Effect.flatMap(appId, use);

      return {
        get: (callId) => authorize(call((appId) => calls.getSipCall({ appId, callId }))),
        accept: (callId, options) =>
          authorize(
            call((appId) =>
              calls.acceptSipCall({
                appId,
                callId,
                initialMixConfig: options?.inputs ? mixConfig(options.inputs) : undefined,
              }),
            ),
          ),
        reject: (callId, { statusCode, reason }) =>
          authorize(call((appId) => calls.rejectSipCall({ appId, callId, statusCode, reason }))),
        mix: (callId, { requestId, inputs }) =>
          authorize(
            call((appId) =>
              calls.updateSipCallMix({ appId, callId, requestId, mixConfig: mixConfig(inputs) }),
            ),
          ),
        terminate: (callId, reason) =>
          authorize(call((appId) => calls.terminateSipCall({ appId, callId, reason }))),
      } satisfies SipCallsClient;
    }),
  ),
);

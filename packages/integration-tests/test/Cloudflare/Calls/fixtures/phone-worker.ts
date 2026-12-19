import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

export const PhoneApp = Cloudflare.Calls.App("PhoneApp", {});

// Declared without a webhook: the Worker's event source supplies it.
export const Line = Effect.gen(function* () {
  const app = yield* PhoneApp;
  return yield* Cloudflare.Calls.SipConfig("Line", {
    appId: app.appId,
    appSecret: app.secret,
  });
});

/**
 * Receives the line's call events and controls calls with the app's secret.
 * No phone dials in during the test, so every call id is unknown to
 * Cloudflare: each route reports the typed outcome of the call it makes.
 */
export default class PhoneWorker extends Cloudflare.Worker<PhoneWorker>()(
  "PhoneWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const sip = yield* Cloudflare.Calls.ControlSipCalls(yield* PhoneApp);

    // Succeeds (204) only when the event was verified and the app's secret
    // was accepted: an unknown call is `SipNotFound`, a bad secret is not.
    yield* Cloudflare.Calls.consumeSipEvents(yield* Line, (event) =>
      Effect.gen(function* () {
        if (event.type !== "sip.incoming_call") return;
        yield* sip.accept(event.callId).pipe(Effect.catchTag("SipNotFound", () => Effect.void));
      }).pipe(Effect.orDie),
    );

    const outcome = <A, E extends { _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.map(() => "ok"),
        Effect.catch((error) => Effect.succeed(error._tag)),
        Effect.flatMap((outcome) => HttpServerResponse.json({ outcome })),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        const callId = url.searchParams.get("callId") ?? "";
        switch (url.pathname) {
          case "/get":
            return yield* outcome(sip.get(callId));
          case "/accept":
            return yield* outcome(
              sip.accept(callId, { inputs: [{ sessionId: "session", trackName: "mic" }] }),
            );
          case "/reject":
            return yield* outcome(sip.reject(callId, { statusCode: 486, reason: "Busy Here" }));
          case "/mix":
            return yield* outcome(sip.mix(callId, { requestId: "mix-1", inputs: [] }));
          case "/terminate":
            return yield* outcome(sip.terminate(callId, "agent_hangup"));
          default:
            return HttpServerResponse.text("ok");
        }
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Cloudflare.Calls.ControlSipCallsHttp, Cloudflare.Calls.SipEventSourceLive),
    ),
  ),
) {}

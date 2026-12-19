import { createHmac } from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { withAppSecret } from "@alchemy.run/cloudflare/Calls/SipConfig";
import { sipEventsPath } from "@alchemy.run/cloudflare/Calls/SipEventSource";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as calls from "@distilled.cloud/cloudflare/realtime";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import PhoneWorker, { Line, PhoneApp } from "./fixtures/phone-worker.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
});
const { executeWhenReady, getWhenReady } = Test;

const tags = [
  "provider:cloudflare",
  "provider:cloudflare:calls",
  "provider:cloudflare:worker",
  "live",
];

const Stack = Alchemy.Stack(
  "SipCallsTestStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const app = yield* PhoneApp;
    const line = yield* Line;
    const worker = yield* PhoneWorker;
    return {
      url: worker.url.as<string>(),
      appId: app.appId,
      appSecret: app.secret,
      sipConfigId: line.sipConfigId,
      sipUri: line.sipUri,
      signingSecret: line.signingSecret,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 180_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 120_000 });

// A well-formed call id that no call has: nothing dials in during the test.
const UNKNOWN_CALL = "0".repeat(64);

/** A delivery signed the way Cloudflare signs SIP call events. */
const delivery = (url: string, secret: string, event: { id: string; [key: string]: unknown }) => {
  const body = JSON.stringify(event);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", secret)
    .update(`${event.id}.${timestamp}.${body}`)
    .digest("hex");
  return HttpClientRequest.post(url).pipe(
    HttpClientRequest.setHeaders({
      "Content-Type": "application/json",
      "Webhook-Id": event.id,
      "Webhook-Timestamp": timestamp,
      "Webhook-Signature": `v1=${signature}`,
    }),
    HttpClientRequest.bodyText(body),
  );
};

test(
  "consumeSipEvents points the dial-in address at the Worker",
  Effect.gen(function* () {
    const { url, appId, appSecret, sipConfigId, sipUri } = yield* stack;
    const live = yield* calls.getSipConfig({ appId, sipConfigId }).pipe(withAppSecret(appSecret));
    expect(live.webhook).toEqual({
      url: `${url.replace(/\/+$/, "")}${sipEventsPath({ LogicalId: "Line" })}`,
      signingSecretConfigured: true,
    });
    expect(live.sipUri).toEqual(sipUri);
  }),
  { tags, timeout: 60_000 },
);

test(
  "consumeSipEvents runs the handler for a signed event and rejects the rest",
  Effect.gen(function* () {
    const { url, appId, sipConfigId, signingSecret } = yield* stack;
    const base = url.replace(/\/+$/, "");
    const route = `${base}${sipEventsPath({ LogicalId: "Line" })}`;
    yield* getWhenReady(base);

    const event = {
      id: `sip.incoming_call:${UNKNOWN_CALL}`,
      type: "sip.incoming_call",
      createdAtMs: Date.now(),
      appId,
      sipConfigId,
      callId: UNKNOWN_CALL,
    };

    // Signed with the address's secret: the handler runs, and its accept
    // reaches Cloudflare with the app's secret.
    const accepted = yield* executeWhenReady(delivery(route, Redacted.value(signingSecret), event));
    expect(accepted.status).toBe(204);

    const client = yield* HttpClient.HttpClient;
    const forged = yield* client.execute(delivery(route, "f".repeat(64), event));
    expect(forged.status).toBe(401);

    // Signed, but not a call event.
    const malformed = yield* client.execute(
      delivery(route, Redacted.value(signingSecret), { id: "sip.incoming_call:x" }),
    );
    expect(malformed.status).toBe(400);

    expect((yield* client.get(route)).status).toBe(405);
  }),
  { tags, timeout: 120_000 },
);

for (const action of ["get", "accept", "reject", "mix", "terminate"] as const) {
  test(
    `ControlSipCalls ${action} reaches the SIP API with the app's secret`,
    Effect.gen(function* () {
      const { url } = yield* stack;
      const base = url.replace(/\/+$/, "");
      yield* getWhenReady(base);
      const client = yield* HttpClient.HttpClient;

      // An authenticated request for a call that doesn't exist.
      const unknown = yield* client.get(`${base}/${action}?callId=${UNKNOWN_CALL}`);
      expect(yield* unknown.json).toEqual({ outcome: "SipNotFound" });

      // A call id that isn't 64 hexadecimal characters.
      const invalid = yield* client.get(`${base}/${action}?callId=not-a-call-id`);
      expect(yield* invalid.json).toEqual({ outcome: "SipInvalidParams" });
    }),
    { tags, timeout: 120_000 },
  );
}

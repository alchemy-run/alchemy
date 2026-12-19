import * as Cloudflare from "@alchemy.run/cloudflare";
import { PARKED_WEBHOOK_URL, withAppSecret } from "@alchemy.run/cloudflare/Calls/SipConfig";
import { sipEventsPath } from "@alchemy.run/cloudflare/Calls/SipEventSource";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as calls from "@distilled.cloud/cloudflare/realtime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { MinimumLogLevel } from "effect/References";
import PhoneWorker, { Line, PhoneApp } from "./fixtures/phone-worker.ts";

// `dev: true` runs local providers behind the RPC sidecar proxy by default,
// matching the process topology of the real `alchemy dev` command.
const { test } = Test.make({ providers: Cloudflare.providers(), dev: true });
const { executeWhenReady, getWhenReady } = Test;

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const UNKNOWN_CALL = "0".repeat(64);

const program = Effect.gen(function* () {
  const app = yield* PhoneApp;
  const line = yield* Line;
  const worker = yield* PhoneWorker;
  return { url: worker.url.as<string>(), app, line };
});

/**
 * Under `alchemy dev` the Worker is local and the app and its dial-in
 * address are real. Cloudflare can't deliver to localhost, so a new address
 * is parked instead of failing the stack, and the Worker still controls
 * calls through the real SIP API.
 */
test.provider(
  "a new dial-in address is parked, and the local Worker controls calls",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { url, app, line } = yield* stack.deploy(program);
      const base = url.replace(/\/+$/, "");
      // Proof the Worker is the local one.
      expect(new URL(base).hostname).toMatch(/^(localhost|127\.0\.0\.1|.*\.localhost)$/);

      // A real address, pointed nowhere.
      expect(line.sipUri).toEqual(`sips:${line.username}@sip.rtc.live.cloudflare.com`);
      expect(line.webhookUrl).toEqual(PARKED_WEBHOOK_URL);
      const live = yield* calls
        .getSipConfig({ appId: app.appId, sipConfigId: line.sipConfigId })
        .pipe(withAppSecret(app.secret));
      expect(live.webhook.url).toEqual(PARKED_WEBHOOK_URL);

      // The local Worker reaches the real SIP API with the app's secret.
      yield* getWhenReady(base);
      const client = yield* HttpClient.HttpClient;
      const unknown = yield* client.get(`${base}/get?callId=${UNKNOWN_CALL}`);
      expect(yield* unknown.json).toEqual({ outcome: "SipNotFound" });

      // The event route is claimed locally and still verifies deliveries.
      const forged = yield* executeWhenReady(
        HttpClientRequest.post(`${base}${sipEventsPath({ LogicalId: "Line" })}`).pipe(
          HttpClientRequest.setHeaders({
            "Webhook-Id": "sip.incoming_call:x",
            "Webhook-Timestamp": String(Math.floor(Date.now() / 1000)),
            "Webhook-Signature": `v1=${"0".repeat(64)}`,
          }),
          HttpClientRequest.bodyText("{}"),
        ),
      );
      expect(forged.status).toBe(401);

      // Redeploying under dev leaves the address as it is.
      const again = yield* stack.deploy(program);
      expect(again.line.sipConfigId).toEqual(line.sipConfigId);
      expect(again.line.version).toEqual(line.version);

      yield* stack.destroy();
      const gone = yield* calls
        .getSipConfig({ appId: app.appId, sipConfigId: line.sipConfigId })
        .pipe(withAppSecret(app.secret), Effect.flip);
      expect(gone._tag).toEqual("SipNotFound");
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:calls",
      "provider:cloudflare:worker",
      "local",
      "live",
    ],
    timeout: 180_000,
  },
);

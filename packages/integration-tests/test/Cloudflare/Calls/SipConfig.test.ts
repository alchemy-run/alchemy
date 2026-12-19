import * as Cloudflare from "@alchemy.run/cloudflare";
import { withAppSecret } from "@alchemy.run/cloudflare/Calls/SipConfig";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as calls from "@distilled.cloud/cloudflare/realtime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const tags = ["provider:cloudflare", "provider:cloudflare:calls", "live"];

const SIGNING_SECRET_A = "a".repeat(64);
const SIGNING_SECRET_B = "b".repeat(64);

/** The address as the SIP API reports it, read with the app's own secret. */
const getConfig = (
  config: { appId: string; sipConfigId: string },
  secret: Redacted.Redacted<string>,
) =>
  calls
    .getSipConfig({ appId: config.appId, sipConfigId: config.sipConfigId })
    .pipe(withAppSecret(secret));

test.provider(
  "create, update in place, and delete a dial-in address",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deploy = (props: { name?: string; url: string; signingSecret?: string }) =>
        stack.deploy(
          Effect.gen(function* () {
            const app = yield* Cloudflare.Calls.App("App", {});
            const line = yield* Cloudflare.Calls.SipConfig("Line", {
              appId: app.appId,
              appSecret: app.secret,
              name: props.name,
              webhook: {
                url: props.url,
                signingSecret: props.signingSecret ? Redacted.make(props.signingSecret) : undefined,
              },
            });
            return { app, line };
          }),
        );

      // Create, with a generated signing secret.
      const created = yield* deploy({ url: "https://example.com/webhooks/sip" });
      const line = created.line;
      expect(line.sipConfigId).toMatch(/^[0-9a-f]{32}$/);
      expect(line.appId).toEqual(created.app.appId);
      expect(line.sipUri).toEqual(`sips:${line.username}@sip.rtc.live.cloudflare.com`);
      expect(Redacted.value(line.password)).toBeTruthy();
      expect(Redacted.value(line.signingSecret)).toMatch(/^[0-9a-f]{64}$/);
      expect(line.webhookUrl).toEqual("https://example.com/webhooks/sip");
      expect(line.version).toEqual(1);

      const secret = created.app.secret;
      const live = yield* getConfig(line, secret);
      expect(live.name).toEqual(line.name);
      expect(live.username).toEqual(line.username);
      expect(live.webhook).toEqual({
        url: "https://example.com/webhooks/sip",
        signingSecretConfigured: true,
      });

      // Redeploying identical props changes nothing: no version bump.
      const noop = yield* deploy({ url: "https://example.com/webhooks/sip" });
      expect(noop.line.version).toEqual(1);
      expect(Redacted.value(noop.line.signingSecret)).toEqual(Redacted.value(line.signingSecret));

      // Rename only: the webhook is not resent, credentials stay.
      const renamed = yield* deploy({
        name: "alchemy-sip-renamed",
        url: "https://example.com/webhooks/sip",
      });
      expect(renamed.line.sipConfigId).toEqual(line.sipConfigId);
      expect(renamed.line.name).toEqual("alchemy-sip-renamed");
      expect(renamed.line.version).toEqual(2);
      expect(renamed.line.sipUri).toEqual(line.sipUri);
      expect(Redacted.value(renamed.line.password)).toEqual(Redacted.value(line.password));
      expect(Redacted.value(renamed.line.signingSecret)).toEqual(
        Redacted.value(line.signingSecret),
      );
      expect((yield* getConfig(line, secret)).name).toEqual("alchemy-sip-renamed");

      // Move the webhook and set an explicit signing secret.
      const rewired = yield* deploy({
        name: "alchemy-sip-renamed",
        url: "https://example.com/webhooks/sip-v2",
        signingSecret: SIGNING_SECRET_A,
      });
      expect(rewired.line.sipConfigId).toEqual(line.sipConfigId);
      expect(rewired.line.webhookUrl).toEqual("https://example.com/webhooks/sip-v2");
      expect(Redacted.value(rewired.line.signingSecret)).toEqual(SIGNING_SECRET_A);
      expect(rewired.line.version).toEqual(3);
      const rewiredLive = yield* getConfig(line, secret);
      expect(rewiredLive.webhook.url).toEqual("https://example.com/webhooks/sip-v2");
      expect(rewiredLive.name).toEqual("alchemy-sip-renamed");

      // Rotate only the signing secret: Cloudflare can't report it, so the
      // update is driven by state.
      const rotated = yield* deploy({
        name: "alchemy-sip-renamed",
        url: "https://example.com/webhooks/sip-v2",
        signingSecret: SIGNING_SECRET_B,
      });
      expect(Redacted.value(rotated.line.signingSecret)).toEqual(SIGNING_SECRET_B);
      expect(rotated.line.version).toEqual(4);
      expect(Redacted.value(rotated.line.password)).toEqual(Redacted.value(line.password));

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "recreates after an out-of-band delete, and deletes the address before its app",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (name: string) =>
        Effect.gen(function* () {
          const app = yield* Cloudflare.Calls.App("App", {});
          const line = yield* Cloudflare.Calls.SipConfig("Line", {
            appId: app.appId,
            appSecret: app.secret,
            name,
            webhook: { url: "https://example.com/webhooks/sip" },
          });
          return { app, line };
        });

      const first = yield* stack.deploy(program("alchemy-sip-heal"));
      const secret = first.app.secret;
      yield* calls
        .deleteSipConfig({ appId: first.line.appId, sipConfigId: first.line.sipConfigId })
        .pipe(withAppSecret(secret));

      // A redeploy with identical props is a planner no-op, so change a prop
      // to force reconcile: it must see the address is missing and create it.
      const second = yield* stack.deploy(program("alchemy-sip-heal-v2"));
      expect(second.line.name).toEqual("alchemy-sip-heal-v2");
      expect(second.line.sipConfigId).not.toEqual(first.line.sipConfigId);
      expect(second.app.appId).toEqual(first.app.appId);
      // A new address has new credentials, and keeps the signing secret.
      expect(second.line.username).not.toEqual(first.line.username);
      expect(Redacted.value(second.line.signingSecret)).toEqual(
        Redacted.value(first.line.signingSecret),
      );

      const listed = yield* calls
        .listSipConfigs({ appId: second.app.appId })
        .pipe(withAppSecret(secret));
      expect(listed.configs.map((config) => config.id)).toEqual([second.line.sipConfigId]);
      expect(listed.configCount).toEqual(1);

      // Drop only the address: the app stays, and the address is gone.
      const appOnly = yield* stack.deploy(
        Effect.gen(function* () {
          return { app: yield* Cloudflare.Calls.App("App", {}) };
        }),
      );
      expect(appOnly.app.appId).toEqual(first.app.appId);
      const gone = yield* getConfig(second.line, secret).pipe(Effect.flip);
      expect(gone._tag).toEqual("SipNotFound");

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "refuses an address without a webhook, and types the SIP API's errors",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // No `webhook` and no Worker consuming the events: nothing to create.
      const refused = yield* stack
        .deploy(
          Effect.gen(function* () {
            const app = yield* Cloudflare.Calls.App("App", {});
            return yield* Cloudflare.Calls.SipConfig("Line", {
              appId: app.appId,
              appSecret: app.secret,
            });
          }),
        )
        .pipe(Effect.flip);
      expect(refused._tag).toEqual("SipConfigWebhookError");

      // The app was created; the SIP API's own typed errors, with its secret.
      const { app } = yield* stack.deploy(
        Effect.gen(function* () {
          return { app: yield* Cloudflare.Calls.App("App", {}) };
        }),
      );
      const listed = yield* calls
        .listSipConfigs({ appId: app.appId })
        .pipe(withAppSecret(app.secret));
      expect(listed.configs).toEqual([]);
      expect(listed.maxConfigsPerApp).toEqual(10);

      const create = (webhook: { url: string; signingSecret: string }) =>
        calls
          .createSipConfig({
            appId: app.appId,
            name: "alchemy-sip-errors",
            webhook: { url: webhook.url, signingSecret: Redacted.make(webhook.signingSecret) },
          })
          .pipe(withAppSecret(app.secret), Effect.flip);
      // Cloudflare only delivers to HTTPS URLs, and the secret is 64 hex.
      expect(
        (yield* create({ url: "http://example.com/sip", signingSecret: SIGNING_SECRET_A }))._tag,
      ).toEqual("SipInvalidParams");
      expect(
        (yield* create({ url: "https://example.com/sip", signingSecret: "too-short" }))._tag,
      ).toEqual("SipInvalidParams");

      // An app holds 10 addresses: the 11th is a quota error, not a rate limit.
      const add = (index: number) =>
        calls
          .createSipConfig({
            appId: app.appId,
            name: `alchemy-sip-limit-${index}`,
            webhook: {
              url: "https://example.com/sip",
              signingSecret: Redacted.make(SIGNING_SECRET_A),
            },
          })
          .pipe(withAppSecret(app.secret));
      const filled = yield* Effect.forEach(
        Array.from({ length: 10 }, (_, index) => index),
        add,
        {
          concurrency: 5,
        },
      );
      const overLimit = yield* add(10).pipe(Effect.flip);
      expect(overLimit._tag).toEqual("SipConfigLimitExceeded");
      yield* Effect.forEach(
        filled,
        (config) =>
          calls
            .deleteSipConfig({ appId: app.appId, sipConfigId: config.id })
            .pipe(withAppSecret(app.secret)),
        { concurrency: 5 },
      );

      // Another secret is not the app's.
      const unauthorized = yield* calls
        .listSipConfigs({ appId: app.appId })
        .pipe(withAppSecret(Redacted.make("not-the-app-secret")), Effect.flip);
      expect(unauthorized._tag).toEqual("SipUnauthorized");

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "an address goes with its app: destroy succeeds after the app is deleted out-of-band",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      yield* stack.destroy();

      const { app, line } = yield* stack.deploy(
        Effect.gen(function* () {
          const app = yield* Cloudflare.Calls.App("App", {});
          const line = yield* Cloudflare.Calls.SipConfig("Line", {
            appId: app.appId,
            appSecret: app.secret,
            webhook: { url: "https://example.com/webhooks/sip" },
          });
          return { app, line };
        }),
      );

      // Addresses can only be listed with their app's secret, so nothing
      // can enumerate them account-wide. Deleting the app is what removes
      // them: its secret stops working, and the address with it.
      yield* calls.deleteSfuApp({ accountId, appId: app.appId }).pipe(
        Effect.retry({
          while: (e) => e._tag === "Forbidden",
          schedule: Schedule.exponential("500 millis"),
          times: 8,
        }),
      );
      const orphan = yield* getConfig(line, app.secret).pipe(
        Effect.flip,
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }),
      );
      expect(orphan._tag).toEqual("SipNotFound");

      // Both rows are already gone from Cloudflare: destroy still succeeds.
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

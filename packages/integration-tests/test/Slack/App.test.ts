import * as Slack from "@alchemy.run/slack";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Apps from "@distilled.cloud/slack/apps";
import * as Auth from "@distilled.cloud/slack/auth";
import { Credentials } from "@distilled.cloud/slack/Credentials";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: Slack.providers() });

/** Call Slack as the service token the suite manages apps with. */
const asService = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Slack.withServiceToken(effect).pipe(Effect.provide(Slack.serviceTokenFromConfig()));

const tags = ["provider:slack", "provider:slack:app", "live"];

/** The deployed manifest, or `undefined` once the app is gone. */
const exported = (appId: string) =>
  asService(
    Apps.exportManifest({ app_id: appId }).pipe(
      Effect.map((r) => r.manifest as Slack.AppManifest),
      Effect.catchTag(["AppNotFound", "InvalidAppId"], () => Effect.undefined),
    ),
  );

/** Who a token acts as, or the typed error Slack rejects it with. */
const whoami = (token: Redacted.Redacted<string>) =>
  Auth.testAuth({}).pipe(
    Effect.provideService(
      Credentials,
      Effect.succeed({ token, apiBaseUrl: "https://slack.com/api" }),
    ),
  );

const manifest = (description: string, scopes: string[]): Slack.AppManifest => ({
  display_information: { description },
  features: { bot_user: { display_name: "alchemy-test-bot", always_online: false } },
  oauth_config: { scopes: { bot: scopes } },
});

test.provider(
  "create from a manifest, update it in place, delete on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Slack.App("Bot", { manifest: manifest("first", ["chat:write"]) }),
      );
      expect(created.appId).toMatch(/^A/);
      expect(created.clientId).toBeTruthy();
      expect(created.signingSecret && Redacted.value(created.signingSecret)).toBeTruthy();
      expect(created.oauthAuthorizeUrl).toContain("slack.com/oauth");

      // Creating the app installed it: the bot token works as the app's bot.
      expect(created.installedScopes).toEqual({ bot: ["chat:write"], user: [] });
      expect(created.installedTeamId).toBeTruthy();
      const botToken = created.botToken!;
      expect(Redacted.value(botToken)).toMatch(/^xoxb-/);
      const bot = yield* whoami(botToken);
      expect(bot.user_id).toBe(created.botUserId);
      expect(bot.bot_id).toBe(created.botId);
      // The generated name is the logical-ID-based physical name.
      const name = created.manifest.display_information?.name;
      expect(name).toBeTruthy();

      let deployed = yield* exported(created.appId);
      expect(deployed?.display_information?.description).toBe("first");
      expect(deployed?.oauth_config?.scopes?.bot).toEqual(["chat:write"]);

      const updated = yield* stack.deploy(
        Slack.App("Bot", { manifest: manifest("second", ["chat:write", "channels:read"]) }),
      );
      expect(updated.appId).toBe(created.appId);
      // Secrets only come back from create; an update keeps them.
      expect(updated.signingSecret && Redacted.value(updated.signingSecret)).toBe(
        created.signingSecret && Redacted.value(created.signingSecret),
      );
      deployed = yield* exported(created.appId);
      expect(deployed?.display_information?.description).toBe("second");
      expect(deployed?.oauth_config?.scopes?.bot).toEqual(["chat:write", "channels:read"]);
      expect(deployed?.display_information?.name).toBe(name);
      // New scopes reinstall the app. Slack keeps the bot and its token.
      expect(updated.installedScopes).toEqual({ bot: ["channels:read", "chat:write"], user: [] });
      expect(Redacted.value(updated.botToken!)).toBe(Redacted.value(botToken));
      expect(updated.botUserId).toBe(created.botUserId);

      const plan = yield* stack.plan(
        Slack.App("Bot", { manifest: manifest("second", ["chat:write", "channels:read"]) }),
      );
      expect(plan.resources.Bot?.action).toEqual("noop");

      yield* stack.destroy();
      expect(yield* exported(created.appId)).toBeUndefined();
      // Deleting the app revoked its token.
      const revoked = yield* whoami(botToken).pipe(Effect.flip);
      expect(revoked._tag).toBe("Unauthorized");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an app deleted out of band is recreated",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const first = yield* stack.deploy(
        Slack.App("Gone", { manifest: manifest("gone", ["chat:write"]) }),
      );
      yield* asService(Apps.deleteManifest({ app_id: first.appId }));

      const second = yield* stack.deploy(
        Slack.App("Gone", { manifest: manifest("back", ["chat:write"]) }),
      );
      expect(second.appId).not.toBe(first.appId);
      // The new app is a new bot with its own token.
      expect(second.botUserId).not.toBe(first.botUserId);
      expect((yield* whoami(second.botToken!)).user_id).toBe(second.botUserId);
      expect((yield* exported(second.appId))?.display_information?.description).toBe("back");

      yield* stack.destroy();
      expect(yield* exported(second.appId)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an invalid manifest fails with a typed error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const result = yield* stack
        .deploy(
          Slack.App("Invalid", {
            manifest: { ...manifest("bad", ["not-a-real-scope"]) },
          }),
        )
        .pipe(Effect.result);
      expect(result._tag).toBe("Failure");
      expect(JSON.stringify(result)).toContain("InvalidManifest");
      // Slack's own account of what is wrong reaches the error message.
      expect(JSON.stringify(result)).toContain("/oauth_config/scopes/bot");
      yield* stack.destroy();
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "install: false manages the manifest without installing the app",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const app = yield* stack.deploy(
        Slack.App("ConfigOnly", { install: false, manifest: manifest("config", ["chat:write"]) }),
      );
      expect(app.botToken).toBeUndefined();
      expect(app.installedScopes).toBeUndefined();
      expect(app.oauthAuthorizeUrl).toContain("slack.com/oauth");

      // Turning install on installs the same app in place.
      const installed = yield* stack.deploy(
        Slack.App("ConfigOnly", { manifest: manifest("config", ["chat:write"]) }),
      );
      expect(installed.appId).toBe(app.appId);
      expect((yield* whoami(installed.botToken!)).user_id).toBe(installed.botUserId);

      yield* stack.destroy();
      expect(yield* exported(app.appId)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);

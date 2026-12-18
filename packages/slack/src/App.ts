import { ConfigError } from "@distilled.cloud/core/errors";
import * as Apps from "@distilled.cloud/slack/apps";
import * as Auth from "@distilled.cloud/slack/auth";
import * as Conversations from "@distilled.cloud/slack/conversations";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  Credentials,
  developer,
  missingDeveloperToken,
  tokenConfig,
  withAppConfigToken,
} from "./Credentials.ts";
import type { Providers } from "./Providers.ts";

/**
 * A Slack app manifest: the app's whole configuration, in Slack's own
 * snake_case format, so a manifest copied from Slack's docs or the app
 * settings page ("App Manifest") works as-is.
 *
 * Only the common sections are typed. Anything else Slack accepts can be
 * added under the same keys.
 *
 * @see https://docs.slack.dev/reference/app-manifest
 */
export interface AppManifest {
  _metadata?: { major_version?: number; minor_version?: number };
  display_information?: {
    /**
     * App name, at most 35 characters. If omitted, a unique name is
     * generated from the app, stage and logical ID.
     */
    name?: string;
    description?: string;
    long_description?: string;
    /** Background color of the app's tile, as a hex code (`#2c2d30`). */
    background_color?: string;
  };
  features?: {
    bot_user?: { display_name: string; always_online?: boolean };
    app_home?: {
      home_tab_enabled?: boolean;
      messages_tab_enabled?: boolean;
      messages_tab_read_only_enabled?: boolean;
    };
    slash_commands?: Array<{
      command: string;
      description: string;
      url?: string;
      usage_hint?: string;
      should_escape?: boolean;
    }>;
    shortcuts?: Array<{
      name: string;
      type: "message" | "global";
      callback_id: string;
      description: string;
    }>;
    unfurl_domains?: string[];
    assistant_view?: { assistant_description: string; suggested_prompts?: unknown[] };
    [feature: string]: unknown;
  };
  oauth_config?: {
    scopes?: { bot?: string[]; user?: string[] };
    redirect_urls?: string[];
    token_management_enabled?: boolean;
  };
  settings?: {
    event_subscriptions?: {
      /** Public URL Slack posts Events API deliveries to. */
      request_url?: string;
      bot_events?: string[];
      user_events?: string[];
    };
    interactivity?: {
      is_enabled: boolean;
      request_url?: string;
      message_menu_options_url?: string;
    };
    org_deploy_enabled?: boolean;
    socket_mode_enabled?: boolean;
    token_rotation_enabled?: boolean;
    allowed_ip_address_ranges?: string[];
    function_runtime?: "remote" | "slack";
    [setting: string]: unknown;
  };
  [section: string]: unknown;
}

export interface AppProps {
  /**
   * The app's manifest. Every deploy sends the whole manifest
   * (`apps.manifest.update` replaces the configuration), so settings changed
   * in the app's settings page are reset to what the manifest says.
   */
  manifest: AppManifest;
  /**
   * Install the app to the workspace or Enterprise org the profile signed in
   * to, and again whenever the manifest's scopes change. The install returns
   * the app's tokens (`botToken`, `userToken`, `appToken`). Needs a signed-in
   * profile; set `false` to only manage the app's configuration.
   * @default true when the profile signed in, false when it only holds pasted tokens
   */
  install?: boolean;
}

export interface AppAttributes {
  /** App ID (`A…`). Empty for a looked-up app whose token doesn't reveal it. */
  appId: string;
  /** Workspace the app was created in. */
  teamId: string;
  /** OAuth client ID. */
  clientId: string;
  /**
   * OAuth client secret. Slack returns it only when the app is created, so an
   * adopted app has none.
   */
  clientSecret: Redacted.Redacted<string> | undefined;
  /**
   * Signing secret Slack signs every request to the app's URLs with. Slack
   * returns it only when the app is created, so an adopted app has none.
   */
  signingSecret: Redacted.Redacted<string> | undefined;
  /** Legacy verification token (prefer `signingSecret`). */
  verificationToken: Redacted.Redacted<string> | undefined;
  /**
   * URL that installs the app to a workspace with the manifest's scopes, for
   * an app that Alchemy did not install (`install: false`).
   */
  oauthAuthorizeUrl: string;
  /** The manifest as deployed. */
  manifest: AppManifest;
  /**
   * Bot token (`xoxb-`) the install issued. `undefined` when the app is not
   * installed or has no bot scopes.
   */
  botToken: Redacted.Redacted<string> | undefined;
  /** User token (`xoxp-`) the install issued, when the manifest asks for user scopes. */
  userToken: Redacted.Redacted<string> | undefined;
  /** App-level token (`xapp-`) the install issued, when Slack returns one. */
  appToken: Redacted.Redacted<string> | undefined;
  /** The bot's user ID (`U…`), the author of the messages it posts. */
  botUserId: string | undefined;
  /** The bot ID (`B…`). */
  botId: string | undefined;
  /** Workspace or Enterprise org the app is installed to. */
  installedTeamId: string | undefined;
  /** The scopes the current tokens were issued with, bot scopes first. */
  installedScopes: { bot: string[]; user: string[] } | undefined;
}

/**
 * Props for {@link App.lookup}: an app this stack doesn't manage, by the bot
 * token of its install.
 */
export interface AppLookup {
  /** The app's bot token (`xoxb-`), for example `Config.redacted("SLACK_BOT_TOKEN")`. */
  token: Redacted.Redacted<string>;
}

export type App = Resource<"Slack.App", AppProps, AppAttributes, never, Providers, AppLookup>;

/**
 * A Slack app, managed through the App Manifest API: its name, bot user,
 * scopes, slash commands, event subscriptions and interactivity URLs.
 *
 * With a signed-in profile (`alchemy profile edit --add Slack`, "Sign in"),
 * Alchemy creates the app, installs it to the workspace or Enterprise org you
 * signed in to, and keeps the tokens the install returns as attributes:
 * nobody opens a consent screen or pastes a token. Changing the manifest's
 * scopes reinstalls the app, and Slack keeps the same bot token. Destroying
 * the app uninstalls and deletes it.
 *
 * The install uses the methods of Slack's own CLI, which Slack does not
 * document. A profile that holds only an app configuration token can still
 * manage the manifest: the app is then created but not installed, and a
 * person installs it once through `oauthAuthorizeUrl`.
 *
 * Slack apps carry no tags, and there is no API to list them, so
 * `alchemy unsafe nuke` can't find leaked apps.
 *
 * ### Creating an App
 * **Example:** A bot that can post and read mentions
 * ```typescript
 * const app = yield* Slack.App("Bot", {
 *   manifest: {
 *     display_information: { name: "Deploy Bot" },
 *     features: { bot_user: { display_name: "deploy-bot", always_online: true } },
 *     oauth_config: {
 *       scopes: { bot: ["chat:write", "app_mentions:read", "channels:read"] },
 *     },
 *   },
 * });
 * // app.botToken is the installed bot's token (a secret)
 * ```
 *
 * **Example:** Manage the configuration only
 * ```typescript
 * const app = yield* Slack.App("Bot", {
 *   install: false,
 *   manifest: {
 *     features: { bot_user: { display_name: "deploy-bot" } },
 *     oauth_config: { scopes: { bot: ["chat:write"] } },
 *   },
 * });
 * // a person opens app.oauthAuthorizeUrl once to install it
 * ```
 *
 * **Example:** A slash command served by your own endpoint
 * ```typescript
 * const app = yield* Slack.App("Ops", {
 *   manifest: {
 *     features: {
 *       bot_user: { display_name: "ops" },
 *       slash_commands: [
 *         {
 *           command: "/deploy",
 *           description: "Deploy a service",
 *           url: "https://ops.example.com/slack/commands",
 *         },
 *       ],
 *     },
 *     oauth_config: { scopes: { bot: ["commands"] } },
 *   },
 * });
 * ```
 *
 * ### Using an App Installed by Hand
 * `Slack.App.lookup` finds an app this stack doesn't manage by its bot token,
 * so channels and bindings can act as it. Only what the token reveals is
 * known: the app, its bot and its workspace, not its secrets or manifest.
 *
 * **Example:** Act as an existing bot
 * ```typescript
 * const app = Slack.App.lookup({ token: yield* Config.redacted("SLACK_BOT_TOKEN") });
 * const alerts = yield* Slack.Channel("Alerts", { app });
 * ```
 *
 * ### Receiving Events
 * To point the app's Events API URL at a Worker, let {@link consumeEvents}
 * create the app inside the Worker: it sets `request_url` to the Worker's URL
 * and binds the signing secret into it.
 *
 * @resource
 * @product App
 */
export const App = Resource<App>("Slack.App");

/** The manifest with a generated name when none is set. */
const desiredManifest = (id: string, manifest: AppManifest) =>
  Effect.gen(function* () {
    const name =
      manifest.display_information?.name ?? (yield* createPhysicalName({ id, maxLength: 35 }));
    return {
      ...manifest,
      _metadata: manifest._metadata ?? { major_version: 1, minor_version: 1 },
      display_information: { ...manifest.display_information, name },
    } satisfies AppManifest;
  });

/** Whether every value `desired` sets is the same in `observed`. */
const covers = (observed: unknown, desired: unknown): boolean => {
  if (Array.isArray(desired)) {
    return (
      Array.isArray(observed) &&
      observed.length === desired.length &&
      desired.every((value, index) => covers(observed[index], value))
    );
  }
  if (desired !== null && typeof desired === "object") {
    if (observed === null || typeof observed !== "object") return false;
    return Object.entries(desired).every(
      ([key, value]) =>
        value === undefined || covers((observed as Record<string, unknown>)[key], value),
    );
  }
  return observed === desired;
};

const asRedacted = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? value : Redacted.make(value);

/** The deployed manifest, or `undefined` once the app is gone. */
const exportManifest = (appId: string) =>
  Apps.exportManifest({ app_id: appId }).pipe(
    Effect.map((response) => response.manifest as AppManifest),
    Effect.catchTag(["AppNotFound", "InvalidAppId"], () => Effect.undefined),
  );

/**
 * Whether Slack rejected the manifest because a request URL didn't answer
 * its `url_verification` challenge yet — a Worker deployed seconds ago may
 * not be reachable, so the call is retried.
 */
const isUnverifiedUrl = (error: { readonly _tag: string; readonly body?: unknown }) =>
  error._tag === "InvalidManifest" && JSON.stringify(error.body ?? "").includes("request_url");

const verificationRetry = {
  while: isUnverifiedUrl,
  times: 8,
  schedule: Schedule.exponential(Duration.seconds(2), 1.5),
} as const;

const scopesOf = (manifest: AppManifest) => ({
  bot: [...(manifest.oauth_config?.scopes?.bot ?? [])].sort(),
  user: [...(manifest.oauth_config?.scopes?.user ?? [])].sort(),
});

const sameScopes = (
  a: { bot: string[]; user: string[] } | undefined,
  b: { bot: string[]; user: string[] },
) => a !== undefined && a.bot.join() === b.bot.join() && a.user.join() === b.user.join();

const notInstalled = {
  botToken: undefined,
  userToken: undefined,
  appToken: undefined,
  botUserId: undefined,
  botId: undefined,
  installedTeamId: undefined,
  installedScopes: undefined,
} satisfies Partial<AppAttributes>;

/**
 * Install the app when it isn't installed with the manifest's scopes, and
 * return the install's attributes. Slack's install is idempotent: with the
 * same scopes it returns the tokens it already issued, so an adopted app
 * (one with no token in state) gets its token back the same way.
 */
const syncInstall = Effect.fn(function* (
  appId: string,
  manifest: AppManifest,
  install: boolean | undefined,
  output: AppAttributes | undefined,
) {
  const signedIn = yield* developer;
  if (install === false || (install === undefined && signedIn === undefined)) {
    return output?.botToken === undefined ? notInstalled : pickInstall(output);
  }
  if (signedIn === undefined) {
    return yield* new ConfigError({ message: missingDeveloperToken() });
  }
  const desired = scopesOf(manifest);
  // Nothing to grant: Slack has no token to issue for an app without scopes.
  if (desired.bot.length === 0 && desired.user.length === 0) return notInstalled;

  const asDeveloper = Effect.provideService(
    Credentials,
    Effect.succeed(tokenConfig(signedIn.token, signedIn.apiBaseUrl)),
  );
  const teamId =
    signedIn.teamId ?? (yield* Auth.testAuth({}).pipe(asDeveloper)).team_id ?? undefined;
  const installed =
    teamId === undefined
      ? false
      : yield* Apps.getAppStatus({ app_ids: [appId], team_id: teamId }).pipe(
          asDeveloper,
          Effect.map((status) => status.apps.some((app) => app.is_installed === true)),
        );
  if (installed && output?.botToken !== undefined && sameScopes(output.installedScopes, desired)) {
    return pickInstall(output);
  }

  const result = yield* Apps.installDeveloperApp({ app_id: appId, bot_scopes: desired.bot }).pipe(
    asDeveloper,
  );
  const botToken = asRedacted(result.api_access_tokens?.bot);
  const identity =
    botToken === undefined
      ? undefined
      : yield* Auth.testAuth({}).pipe(
          Effect.provideService(
            Credentials,
            Effect.succeed(tokenConfig(botToken, signedIn.apiBaseUrl)),
          ),
        );
  if (botToken !== undefined) {
    yield* awaitTokenAccepted(botToken, signedIn.apiBaseUrl);
  }
  return {
    botToken,
    userToken: asRedacted(result.api_access_tokens?.user),
    appToken: asRedacted(result.api_access_tokens?.app_level),
    botUserId: identity?.user_id ?? undefined,
    botId: identity?.bot_id ?? undefined,
    installedTeamId: result.team_id ?? teamId,
    installedScopes: desired,
  } satisfies Partial<AppAttributes>;
});

/**
 * Wait until Slack accepts a token it just issued. For about a second after
 * an install, `auth.test` and `auth.teams.list` accept the new bot token
 * while the rest of the Web API still answers `invalid_auth` (seen live), so
 * a resource created right after the app would fail. The probe is a read the
 * token may lack the scope for: any answer other than `invalid_auth` means
 * the token is known.
 */
const awaitTokenAccepted = (token: Redacted.Redacted<string>, apiBaseUrl: string) =>
  Effect.gen(function* () {
    // An org-wide token must name a workspace, or Slack rejects the call
    // before it ever checks the token.
    const team = yield* Auth.listTeams.items({ limit: 1 }).pipe(Stream.runHead);
    yield* Conversations.listConversations({
      limit: 1,
      team_id: team._tag === "Some" ? team.value.id : undefined,
    }).pipe(
      Effect.retry({
        while: (error) => error._tag === "Unauthorized",
        schedule: Schedule.spaced(Duration.millis(300)),
        times: 20,
      }),
      Effect.catchIf(
        (error) => error._tag !== "Unauthorized",
        () => Effect.void,
      ),
    );
  }).pipe(Effect.provideService(Credentials, Effect.succeed(tokenConfig(token, apiBaseUrl))));

const pickInstall = (output: AppAttributes) => ({
  botToken: output.botToken,
  userToken: output.userToken,
  appToken: output.appToken,
  botUserId: output.botUserId,
  botId: output.botId,
  installedTeamId: output.installedTeamId,
  installedScopes: output.installedScopes,
});

export const AppProvider = () =>
  Provider.succeed(App, {
    stables: ["appId", "teamId", "clientId", "clientSecret", "signingSecret", "verificationToken"],

    // Apps can't be listed through the Web API.
    list: () => Effect.succeed([]),

    lookup: Effect.fn(function* ({ token }) {
      const ambient = yield* yield* Credentials;
      const identity = yield* Auth.testAuth({}).pipe(
        Effect.provideService(Credentials, Effect.succeed(tokenConfig(token, ambient.apiBaseUrl))),
        // A token Slack rejects names no app.
        Effect.catchTag("Unauthorized", () => Effect.undefined),
      );
      if (identity === undefined) return undefined;
      return {
        // `auth.test` names the app only for some token kinds; a bot token
        // from an org install comes back without one.
        appId: identity.app_id ?? "",
        teamId: identity.team_id ?? "",
        // A token says who it is, not the app's configuration or secrets.
        clientId: "",
        clientSecret: undefined,
        signingSecret: undefined,
        verificationToken: undefined,
        oauthAuthorizeUrl: "",
        manifest: {},
        botToken: token,
        userToken: undefined,
        appToken: undefined,
        botUserId: identity.user_id ?? undefined,
        botId: identity.bot_id ?? undefined,
        installedTeamId: identity.team_id ?? undefined,
        installedScopes: undefined,
      } satisfies AppAttributes;
    }),

    read: Effect.fn(function* ({ output }) {
      if (output?.appId === undefined) return undefined;
      const manifest = yield* withAppConfigToken(exportManifest(output.appId));
      return manifest === undefined ? undefined : { ...output, manifest };
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const manifest = yield* desiredManifest(id, news.manifest);
      return yield* withAppConfigToken(
        Effect.gen(function* () {
          // Observe — the app ID is server-assigned; the cached one is our
          // only handle, and an app deleted out of band reads as missing.
          const observed =
            output?.appId !== undefined ? yield* exportManifest(output.appId) : undefined;

          // Ensure — create the app from the manifest.
          if (output === undefined || observed === undefined) {
            const created = yield* Apps.createManifest({
              manifest: JSON.stringify(manifest),
            }).pipe(Effect.retry(verificationRetry));
            return {
              appId: created.app_id,
              teamId: created.team_id ?? "",
              clientId: created.credentials.client_id ?? "",
              clientSecret: asRedacted(created.credentials.client_secret),
              signingSecret: asRedacted(created.credentials.signing_secret),
              verificationToken: asRedacted(created.credentials.verification_token),
              oauthAuthorizeUrl: created.oauth_authorize_url ?? "",
              manifest: (yield* exportManifest(created.app_id)) ?? manifest,
              // A crash after this point leaves an uninstalled app in state;
              // the next deploy's sync installs it.
              ...(yield* syncInstall(created.app_id, manifest, news.install, undefined)),
            } satisfies AppAttributes;
          }

          // Sync — send the manifest only when the deployed one differs.
          if (!covers(observed, manifest)) {
            yield* Apps.updateManifest({
              app_id: output.appId,
              manifest: JSON.stringify(manifest),
            }).pipe(Effect.retry(verificationRetry));
          }
          return {
            ...output,
            manifest: (yield* exportManifest(output.appId)) ?? manifest,
            ...(yield* syncInstall(output.appId, manifest, news.install, output)),
          } satisfies AppAttributes;
        }),
      );
    }),

    delete: Effect.fn(function* ({ output }) {
      const signedIn = yield* developer;
      if (signedIn === undefined) {
        // `apps.manifest.delete` answers `no_permission` for an app that is
        // already gone, so look first.
        yield* withAppConfigToken(
          Effect.gen(function* () {
            if ((yield* exportManifest(output.appId)) === undefined) return;
            yield* Apps.deleteManifest({ app_id: output.appId }).pipe(
              Effect.catchTag(["AppNotFound", "InvalidAppId"], () => Effect.void),
            );
          }),
        );
        return;
      }
      // Deleting an installed app uninstalls it and revokes its tokens.
      yield* Apps.deleteApp({ app_id: output.appId }).pipe(
        Effect.provideService(
          Credentials,
          Effect.succeed(tokenConfig(signedIn.token, signedIn.apiBaseUrl)),
        ),
        Effect.catchTag(["AppNotFound", "InvalidAppId"], () => Effect.void),
      );
    }),
  });

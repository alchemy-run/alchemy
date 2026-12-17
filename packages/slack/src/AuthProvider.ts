import { credentials as slackCredentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/slack";
import * as Apps from "@distilled.cloud/slack/apps";
import * as Tooling from "@distilled.cloud/slack/tooling";
import {
  AuthError,
  AuthProviderLayer,
  type ConfigureField,
  type ConfigureMethod,
} from "alchemy/Auth/AuthProvider";
import { displayRedacted } from "alchemy/Auth/Credentials";
import { getEnv, getEnvRedacted, mapPromptCancellation } from "alchemy/Auth/Env";
import {
  collectFieldValues,
  storedSecret,
  storedValueText,
  validateFieldValues,
  type StoredValues,
} from "alchemy/Auth/StoredAuthProvider";
import * as Interaction from "alchemy/Interaction";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export const SLACK_AUTH_PROVIDER_NAME = "Slack";

/**
 * Slack credentials as Alchemy resolves them.
 *
 * Slack authorizes each Web API family with a different token:
 *
 * - `developer` (`xoxe.xoxp-`) — what signing in returns: a token for the
 *   person, on the methods Slack's own CLI uses. With it `Slack.App` creates
 *   an app, installs it and reads back its bot token, so nothing else has to
 *   be pasted. It expires after 12 hours and is rotated like `appConfig`. A
 *   service token (`slack auth token`, `SLACK_SERVICE_TOKEN`) does not expire.
 * - `botToken` (`xoxb-`) — the bot of an app someone installed by hand.
 *   Channels, bookmarks, canvases and user groups call the API as this bot
 *   when a stack does not name an app. Empty when the profile only signed in.
 * - `userToken` (`xoxp-`) — optional; methods Slack only allows on behalf
 *   of a person.
 * - `appConfig` — an app configuration token (`xoxe.xoxp-`) for the App
 *   Manifest API, which `Slack.App` uses. Configuration tokens expire after
 *   12 hours, so the profile keeps the refresh token and Alchemy rotates it
 *   (`tooling.tokens.rotate`) when the access token is missing or about to
 *   expire, saving the new pair back to the profile.
 */
export interface SlackResolvedCredentials {
  readonly botToken: Redacted.Redacted<string>;
  readonly developer?: {
    readonly token: Redacted.Redacted<string>;
    /** Epoch milliseconds the token expires at. A service token never does. */
    readonly expiresAt: number | undefined;
    /** Workspace or Enterprise org the person signed in to. */
    readonly teamId: string | undefined;
    readonly enterpriseId: string | undefined;
    readonly userId: string | undefined;
  };
  readonly userToken?: Redacted.Redacted<string>;
  readonly appConfig?: {
    readonly token: Redacted.Redacted<string>;
    /** Epoch milliseconds the configuration token expires at. */
    readonly expiresAt: number | undefined;
  };
  readonly apiBaseUrl: string;
  readonly source: { type: "stored" | "env"; details?: string };
}

/** Rotate the configuration token this long before it expires. */
const ROTATE_BEFORE_MS = 10 * 60 * 1000;

const fields: ReadonlyArray<ConfigureField> = [
  {
    name: "botToken",
    label: "Slack bot token (xoxb-…, optional)",
    description:
      "From your app's OAuth & Permissions page, after installing it to the workspace Alchemy manages.",
    secret: true,
    optional: true,
    validate: (value) =>
      value.startsWith("xoxb-") || value.startsWith("xoxe.xoxb-")
        ? undefined
        : "A bot token starts with xoxb- (or xoxe.xoxb- when token rotation is on).",
  },
  {
    name: "userToken",
    label: "Slack user token (xoxp-…, optional)",
    secret: true,
    optional: true,
  },
  {
    name: "appConfigRefreshToken",
    label: "App configuration refresh token (xoxe-…, optional, for Slack.App)",
    description:
      "From https://api.slack.com/apps → Your App Configuration Tokens → Generate Token. Alchemy rotates it and saves the new pair.",
    secret: true,
    optional: true,
  },
  {
    name: "appConfigToken",
    label: "App configuration access token (xoxe.xoxp-…, optional)",
    description: "Leave empty: Alchemy mints it from the refresh token.",
    secret: true,
    optional: true,
  },
  {
    name: "appConfigTokenExpiresAt",
    label: "App configuration token expiry (epoch ms, optional)",
    optional: true,
  },
  {
    name: "developerToken",
    label: "Developer token (xoxe.xoxp-…, optional)",
    description:
      "What signing in stores. To paste one instead, use a service token from `slack auth token`.",
    secret: true,
    optional: true,
  },
  {
    name: "developerRefreshToken",
    label: "Developer refresh token (xoxe-…, optional)",
    description: "Leave empty for a service token, which does not expire.",
    secret: true,
    optional: true,
  },
  {
    name: "developerTokenExpiresAt",
    label: "Developer token expiry (epoch ms, optional)",
    optional: true,
  },
  { name: "teamId", label: "Team ID the developer token belongs to (optional)", optional: true },
  { name: "enterpriseId", label: "Enterprise org ID (optional)", optional: true },
  { name: "userId", label: "User ID of the person who signed in (optional)", optional: true },
  {
    name: "apiBaseUrl",
    label: "Slack Web API base URL (optional)",
    optional: true,
    placeholder: DEFAULT_API_BASE_URL,
  },
];

const fieldSchemas = Object.fromEntries(
  fields.map((field) => [
    field.name,
    field.optional ? Schema.optional(Schema.String) : Schema.String,
  ]),
);

export type SlackAuthConfig = {
  readonly method: "stored";
  readonly [key: string]: string | undefined;
};

const configSchema = Schema.Struct({
  method: Schema.Literal("stored"),
  ...fieldSchemas,
  // SAFETY: each property schema above is one entry of `fields`.
}) as unknown as Schema.Codec<SlackAuthConfig>;

const toConfig = (values: StoredValues): SlackAuthConfig => ({
  method: "stored",
  ...Object.fromEntries(
    Object.entries(values).flatMap(([key, value]) => {
      const text = storedValueText(value);
      return text === undefined || text === "" ? [] : [[key, text]];
    }),
  ),
});

const toResolved = (
  values: SlackAuthConfig,
  source: SlackResolvedCredentials["source"],
): SlackResolvedCredentials => {
  const appConfigToken = storedSecret(values.appConfigToken);
  const expiresAt = Number(values.appConfigTokenExpiresAt);
  const developerToken = storedSecret(values.developerToken);
  const developerExpiresAt = Number(values.developerTokenExpiresAt);
  return {
    botToken: storedSecret(values.botToken) ?? Redacted.make(""),
    ...(developerToken
      ? {
          developer: {
            token: developerToken,
            expiresAt:
              values.developerTokenExpiresAt !== undefined && Number.isFinite(developerExpiresAt)
                ? developerExpiresAt
                : undefined,
            teamId: values.teamId,
            enterpriseId: values.enterpriseId,
            userId: values.userId,
          },
        }
      : {}),
    ...(values.userToken ? { userToken: Redacted.make(values.userToken) } : {}),
    ...(appConfigToken
      ? {
          appConfig: {
            token: appConfigToken,
            expiresAt: Number.isFinite(expiresAt) ? expiresAt : undefined,
          },
        }
      : {}),
    apiBaseUrl: storedValueText(values.apiBaseUrl) ?? DEFAULT_API_BASE_URL,
    source,
  };
};

const anonymous = (apiBaseUrl: string | undefined) =>
  Layer.mergeAll(
    slackCredentials({
      token: Redacted.make(""),
      apiBaseUrl: apiBaseUrl ?? DEFAULT_API_BASE_URL,
    }),
    FetchHttpClient.layer,
  );

const plain = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

/**
 * Mint a fresh token from a stored refresh token (`tooling.tokens.rotate`),
 * for the app configuration token and the developer token alike. The refresh
 * token is single-use, so the caller saves the returned pair before anything
 * else reads the profile (`read` runs under the profile credentials lock).
 */
const rotatePair = (
  config: SlackAuthConfig,
  keys: {
    readonly token: "appConfigToken" | "developerToken";
    readonly refreshToken: "appConfigRefreshToken" | "developerRefreshToken";
    readonly expiresAt: "appConfigTokenExpiresAt" | "developerTokenExpiresAt";
    readonly name: string;
    readonly renew: string;
  },
) =>
  Effect.gen(function* () {
    const refreshToken = config[keys.refreshToken];
    if (refreshToken === undefined) return config;
    const now = yield* Clock.currentTimeMillis;
    const expiresAt = Number(config[keys.expiresAt]);
    if (
      config[keys.token] !== undefined &&
      Number.isFinite(expiresAt) &&
      expiresAt - now > ROTATE_BEFORE_MS
    ) {
      return config;
    }
    const rotated = yield* Tooling.rotateToken({ refresh_token: Redacted.make(refreshToken) }).pipe(
      // The tokenless form: rotation authenticates with the refresh token.
      Effect.provide(anonymous(config.apiBaseUrl)),
      Effect.mapError((cause) =>
        AuthError.make({
          message:
            cause._tag === "InvalidRefreshToken"
              ? `Slack: the ${keys.name} refresh token was rejected (it is single-use and may have been rotated elsewhere). ${keys.renew}`
              : `Slack: rotating the ${keys.name} token failed: ${cause.message}`,
        }),
      ),
    );
    return {
      ...config,
      [keys.token]: plain(rotated.token),
      [keys.refreshToken]: plain(rotated.refresh_token),
      [keys.expiresAt]: String(rotated.exp * 1000),
    } satisfies SlackAuthConfig;
  });

const rotate = (config: SlackAuthConfig) =>
  rotatePair(config, {
    token: "appConfigToken",
    refreshToken: "appConfigRefreshToken",
    expiresAt: "appConfigTokenExpiresAt",
    name: "app configuration",
    renew:
      "Generate a new one at https://api.slack.com/apps and run `alchemy profile edit --add Slack`.",
  }).pipe(
    Effect.flatMap((rotated) =>
      rotatePair(rotated, {
        token: "developerToken",
        refreshToken: "developerRefreshToken",
        expiresAt: "developerTokenExpiresAt",
        name: "developer",
        renew: "Sign in again with `alchemy profile edit --add Slack`.",
      }),
    ),
  );

/**
 * The version of Slack's CLI whose login Alchemy speaks.
 *
 * Signing in uses the login of Slack's own CLI (`slack login`): Slack hands
 * out a ticket, the person approves it in Slack with `/slackauthticket`, and
 * the challenge code Slack shows them is exchanged for a token. Slack serves
 * the two methods behind it only to a client that names itself as its CLI in
 * the `User-Agent`, at a version it still supports, so Alchemy sends the
 * CLI's name with this version. They are not part of Slack's documented API.
 * If Slack stops accepting them, paste a service token from `slack auth
 * token` instead (the "Paste tokens" method).
 */
const SLACK_CLI_VERSION = "v4.16.0";

const cliUserAgent = Effect.sync(() => {
  const os = process.platform === "win32" ? "windows" : process.platform;
  return `slack-cli/${SLACK_CLI_VERSION} (os: ${os})`;
});

const loginFailed = (cause: { readonly _tag: string; readonly message?: string }) =>
  AuthError.make({
    message:
      cause._tag === "CliUpdateRequired"
        ? "Slack no longer accepts the CLI version Alchemy signs in as. Upgrade Alchemy, or paste a service token from `slack auth token`."
        : `Slack: signing in failed: ${cause.message ?? cause._tag}`,
  });

/** How many wrong or early challenge codes to accept before giving up. */
const CHALLENGE_ATTEMPTS = 5;

const signIn = Effect.gen(function* () {
  const userAgent = yield* cliUserAgent;
  const { ticket } = yield* Apps.generateAuthTicket({
    userAgent,
    slack_cli_version: SLACK_CLI_VERSION,
  }).pipe(Effect.mapError(loginFailed));
  // The ticket is part of the prompt, so it stays on screen while the person
  // switches to Slack and back.
  const instructions = `In any channel or DM of the workspace to sign in to, send:\n\n  /slackauthticket ${ticket}\n\nApprove it, then enter the challenge code Slack shows.`;
  const exchange = (
    attempt: number,
  ): Effect.Effect<
    Apps.ExchangeAuthTicketResponse,
    AuthError,
    Interaction.Interaction | Apps.SlackOpContext
  > =>
    Effect.gen(function* () {
      const challenge = (yield* Interaction.text({
        message: "Slack challenge code",
        description: instructions,
        layout: "stacked",
        validate: (value) => (value.trim().length === 0 ? "Required" : undefined),
      }).pipe(mapPromptCancellation)).trim();
      const result = yield* Apps.exchangeAuthTicket({
        userAgent,
        ticket,
        challenge,
        slack_cli_version: SLACK_CLI_VERSION,
      }).pipe(Effect.mapError(loginFailed));
      if (result.token !== undefined) return result;
      if (attempt >= CHALLENGE_ATTEMPTS) {
        return yield* AuthError.make({
          message: "Slack: the ticket was not approved with that challenge code. Sign in again.",
        });
      }
      yield* Interaction.warning(
        "Slack: not signed in yet. Approve the ticket in Slack, then enter the code it shows.",
      );
      return yield* exchange(attempt + 1);
    });
  const login = yield* exchange(1);
  yield* Interaction.success(
    `Slack: signed in to ${login.team_name ?? login.team_domain ?? login.team_id ?? "Slack"}.`,
  );
  return {
    method: "stored",
    // SAFETY: `exchange` only returns once `token` is set.
    developerToken: plain(login.token!),
    ...(login.refresh_token !== undefined
      ? { developerRefreshToken: plain(login.refresh_token) }
      : {}),
    ...(login.exp !== undefined ? { developerTokenExpiresAt: String(login.exp * 1000) } : {}),
    ...(login.team_id !== undefined ? { teamId: login.team_id } : {}),
    ...(login.enterprise_id !== undefined ? { enterpriseId: login.enterprise_id } : {}),
    ...(login.user_id !== undefined ? { userId: login.user_id } : {}),
  } satisfies SlackAuthConfig;
}).pipe(Effect.provide(anonymous(undefined)));

const readEnvironment = Effect.gen(function* () {
  const botToken =
    (yield* getEnvRedacted("SLACK_BOT_TOKEN")) ?? (yield* getEnvRedacted("SLACK_TOKEN"));
  const serviceToken = yield* getEnvRedacted("SLACK_SERVICE_TOKEN");
  if (!botToken && !serviceToken) {
    return yield* AuthError.make({
      message: "Slack CI credentials not found. Set SLACK_SERVICE_TOKEN or SLACK_BOT_TOKEN.",
    });
  }
  const userToken = yield* getEnvRedacted("SLACK_USER_TOKEN");
  const appConfigToken = yield* getEnvRedacted("SLACK_APP_CONFIG_TOKEN");
  return {
    botToken: botToken ?? Redacted.make(""),
    ...(serviceToken
      ? {
          developer: {
            token: serviceToken,
            expiresAt: undefined,
            teamId: undefined,
            enterpriseId: undefined,
            userId: undefined,
          },
        }
      : {}),
    ...(userToken ? { userToken } : {}),
    ...(appConfigToken ? { appConfig: { token: appConfigToken, expiresAt: undefined } } : {}),
    apiBaseUrl: (yield* getEnv("SLACK_API_URL")) ?? DEFAULT_API_BASE_URL,
    source: { type: "env" as const },
  } satisfies SlackResolvedCredentials;
});

const configureMethods: ReadonlyArray<ConfigureMethod> = [{ method: "stored", fields }];

/**
 * Layer that registers the Slack {@link AuthProvider} into the
 * {@link AuthProviders} registry when built. Included in the Slack
 * `providers()` layer so `alchemy profile edit --add Slack` can configure it.
 */
export const SlackAuth = AuthProviderLayer<SlackAuthConfig, SlackResolvedCredentials>()(
  SLACK_AUTH_PROVIDER_NAME,
  Effect.succeed({
    configSchema,
    configure: (_profileName: string) =>
      Interaction.select({
        message: "Slack authentication method",
        options: [
          {
            value: "login" as const,
            label: "Sign in",
            description: "recommended: approve a ticket in Slack with /slackauthticket",
          },
          {
            value: "stored" as const,
            label: "Paste tokens",
            description: "a service token from `slack auth token`, or a bot token",
          },
        ],
      }).pipe(
        mapPromptCancellation,
        Effect.flatMap((method) =>
          Match.value(method).pipe(
            Match.when("login", () => signIn),
            Match.when("stored", () =>
              collectFieldValues(fields).pipe(
                Effect.map(toConfig),
                Effect.tap(() => Interaction.success("Slack: credentials saved.")),
              ),
            ),
            Match.exhaustive,
          ),
        ),
      ),
    configureWith: (
      _profileName: string,
      input: { readonly method: string; readonly values: Record<string, string> },
    ) =>
      input.method === "stored"
        ? validateFieldValues(SLACK_AUTH_PROVIDER_NAME, fields, input.values).pipe(
            Effect.map(toConfig),
          )
        : Effect.fail(
            AuthError.make({
              message: `Slack: unknown method '${input.method}'. Valid methods: stored.`,
            }),
          ),
    configureMethods,
    login: (_profileName: string, config: SlackAuthConfig) => Effect.succeed(config),
    logout: () => Effect.void,
    details: (_profileName: string, config: SlackAuthConfig) =>
      Effect.succeed({
        lines: fields.flatMap((field) => {
          const value = config[field.name];
          if (value === undefined) return [];
          return [
            {
              key: field.name,
              value: field.secret ? displayRedacted(Redacted.make(value)) : value,
            },
          ];
        }),
      }),
    read: (
      _profileName: string,
      config: SlackAuthConfig,
      updateConfig?: (config: SlackAuthConfig) => Effect.Effect<void, AuthError>,
    ) =>
      Effect.gen(function* () {
        const current = yield* rotate(config);
        if (current !== config && updateConfig !== undefined) {
          yield* updateConfig(current);
        }
        return toResolved(current, { type: "stored" });
      }),
    readEnvironment,
    environment: [
      {
        name: "SLACK_SERVICE_TOKEN",
        required: false,
        secret: true,
        description:
          "Service token from `slack auth token`. Slack.App creates and installs apps with it.",
      },
      {
        name: "SLACK_BOT_TOKEN",
        required: false,
        secret: true,
        alternatives: ["SLACK_TOKEN"],
        description: "Bot token (xoxb-) of an app installed by hand.",
      },
      {
        name: "SLACK_USER_TOKEN",
        required: false,
        secret: true,
        description: "User token (xoxp-) for methods Slack only allows on behalf of a person.",
      },
      {
        name: "SLACK_APP_CONFIG_TOKEN",
        required: false,
        secret: true,
        description:
          "App configuration token (xoxe.xoxp-) for Slack.App. CI cannot rotate it, so mint a fresh one per run.",
      },
      {
        name: "SLACK_API_URL",
        required: false,
        description: "Web API base URL, for a proxy or mock.",
      },
    ],
  }),
);

/**
 * Helpers shared by every Discord resource provider. Not exported from the
 * package barrel.
 */
import { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/discord/Credentials";
import * as discord from "@distilled.cloud/discord/discord";
import { Unowned } from "alchemy/AdoptPolicy";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

/**
 * The application the deploy's bot token belongs to. Every application-level
 * operation (`/applications/{application_id}/...`) takes its id.
 */
export const currentApplication = Effect.fn("Discord.currentApplication")(function* () {
  return yield* discord.getMyApplication({});
});

/** The id of the application the bot token belongs to. */
export const applicationId = Effect.fn("Discord.applicationId")(function* () {
  return (yield* currentApplication()).id;
});

/** The bot user's id. Ownership of guild objects is "created by this bot". */
export const botUserId = Effect.fn("Discord.botUserId")(function* () {
  return (yield* discord.getMyUser({})).id;
});

/**
 * Guilds the bot is a member of. `listMyGuilds` pages by `after` (a guild
 * id) at up to 200 per page.
 */
export const listBotGuilds = Effect.fn("Discord.listBotGuilds")(function* () {
  const guilds: Array<{ id: string; name: string }> = [];
  let after: string | undefined;
  for (;;) {
    const page = (yield* discord.listMyGuilds({ limit: 200, after })) ?? [];
    guilds.push(...page.map((guild) => ({ id: guild.id, name: guild.name })));
    if (page.length < 200) return guilds;
    after = page[page.length - 1]!.id;
  }
});

/**
 * Discord's audit log action types for the objects alchemy creates in a
 * guild (https://discord.com/developers/docs/resources/audit-log#audit-log-entry-object-audit-log-events).
 */
export const AuditLogAction = {
  ChannelCreate: 10,
  ChannelOverwriteCreate: 13,
  RoleCreate: 30,
  InviteCreate: 40,
  WebhookCreate: 50,
  EmojiCreate: 60,
  StageInstanceCreate: 83,
  StickerCreate: 90,
  ScheduledEventCreate: 100,
  SoundboardSoundCreate: 130,
  AutoModerationRuleCreate: 140,
} as const;

/**
 * Ids of the objects of one kind the bot created in a guild, read from the
 * guild's audit log (`VIEW_AUDIT_LOG`). Discord has no tags or labels on
 * guild objects, so "the bot created it" is the ownership marker `list` and
 * cold `read`s use. The audit log keeps 45 days, so older objects are not
 * listed.
 */
export const createdByBot = Effect.fn("Discord.createdByBot")(function* (
  guildId: string,
  actionType: number,
) {
  const userId = yield* botUserId();
  const ids = new Set<string>();
  let before: string | undefined;
  for (let page = 0; page < 50; page++) {
    const log = yield* discord.listGuildAuditLogEntries({
      guild_id: guildId,
      user_id: userId,
      action_type: actionType,
      limit: 100,
      before,
    });
    for (const entry of log.audit_log_entries) {
      if (entry.target_id) ids.add(entry.target_id);
    }
    if (log.audit_log_entries.length < 100) break;
    before = log.audit_log_entries[log.audit_log_entries.length - 1]!.id;
  }
  return ids;
});

/**
 * Whether the bot created object `id` in `guildId` (cold `read`s adopt only
 * what the bot created; anything else is {@link Unowned}).
 */
export const isCreatedByBot = Effect.fn("Discord.isCreatedByBot")(function* (
  guildId: string,
  actionType: number,
  id: string,
) {
  const ids = yield* createdByBot(guildId, actionType).pipe(
    Effect.catchTag("MissingPermissions", () => Effect.succeed(new Set<string>())),
  );
  return ids.has(id);
});

/**
 * `attrs` when `owned`, else {@link Unowned}`(attrs)`, so the engine refuses
 * to take over a foreign object without `--adopt`.
 */
export const ownership = <T extends object>(attrs: T, owned: boolean): T =>
  owned ? attrs : Unowned(attrs);

/**
 * Discord refuses names that contain "discord" or "clyde" for several object
 * kinds (webhooks, bot usernames). Generated names never contain them.
 */
const scrubReserved = (name: string) => name.replace(/discord/gi, "dc").replace(/clyde/gi, "cl");

/**
 * A generated physical name, scrubbed of Discord's reserved words and limited
 * to `charset` (other characters become the delimiter).
 */
export const physicalName = Effect.fn("Discord.physicalName")(function* (
  id: string,
  options: {
    /** The engine's instance id (from `read`/`reconcile` input). */
    readonly instanceId?: string;
    readonly maxLength: number;
    readonly delimiter?: string;
    readonly lowercase?: boolean;
    readonly charset?: RegExp;
  },
) {
  const delimiter = options.delimiter ?? "-";
  const name = scrubReserved(
    yield* createPhysicalName({
      id,
      instanceId: options.instanceId,
      maxLength: options.maxLength,
      delimiter,
      lowercase: options.lowercase ?? false,
    }),
  );
  return options.charset === undefined ? name : name.replace(options.charset, delimiter);
});

/** `0x5865f2`-style integer colors from `#5865F2` or `5865F2` strings. */
export const colorToInt = (color: string | number | undefined | null) =>
  color === undefined || color === null
    ? undefined
    : typeof color === "number"
      ? color
      : Number.parseInt(color.replace(/^#/, ""), 16);

/** Permission bit sets are decimal strings on the wire; accept bigint too. */
export const permissionsToString = (value: string | bigint | number | undefined) =>
  value === undefined ? undefined : value.toString();

/** Shallow structural equality via canonical JSON (sorted keys). */
export const sameJson = (a: unknown, b: unknown) => canonical(a) === canonical(b);

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
      : v,
  );

/** Emoji names: letters, digits and underscores, 2-32 characters. */
export const emojiName = (id: string, instanceId: string, props: { name?: string }) =>
  props.name !== undefined
    ? Effect.succeed(props.name)
    : physicalName(id, {
        instanceId,
        maxLength: 32,
        delimiter: "_",
        charset: /[^A-Za-z0-9_]/g,
      });

class EndpointNotServing extends Data.TaggedError("EndpointNotServing")<{}> {}

/**
 * Wait, bounded at about 30 seconds, until `url` refuses an unsigned POST
 * with 401, as every Discord endpoint must. A just-deployed Worker takes a few
 * seconds to serve; this costs none of the application's write quota (10
 * updates per 5 minutes), which retrying Discord's own check would spend.
 * Returns whether the endpoint answered.
 */
const awaitEndpoint = Effect.fn(function* (url: string) {
  const client = yield* HttpClient.HttpClient;
  return yield* client.post(url, { body: HttpBody.text("{}", "application/json") }).pipe(
    Effect.mapError(() => new EndpointNotServing()),
    Effect.flatMap((res) =>
      res.status === 401 ? Effect.succeed(true) : Effect.fail(new EndpointNotServing()),
    ),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
    Effect.catchTag("EndpointNotServing", () => Effect.succeed(false)),
  );
});

/** Updates to the application, one at a time: they share one small quota and one object. */
const applicationWrites = Semaphore.makeUnsafe(1);

/**
 * Set an endpoint URL on the application. Discord sends it a signed PING and
 * refuses the update (`tags`) when it doesn't answer. An endpoint that serves
 * gets a few more tries while Discord's edge catches up; one that never
 * answered our probe gets one, since Discord will refuse it too.
 */
export const updateEndpoint = <A, E extends { readonly _tag: string }, R>(
  url: string,
  tags: ReadonlyArray<string>,
  update: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const serving = yield* awaitEndpoint(url);
    return yield* update.pipe(
      Effect.retry({
        while: (e) => serving && tags.includes(e._tag),
        schedule: Schedule.spaced("10 seconds"),
        times: 3,
      }),
    );
  }).pipe(applicationWrites.withPermits(1));

/** Run an application update under the same one-at-a-time lock. */
export const withApplicationWrite = applicationWrites.withPermits(1);

/**
 * What a Discord resource needs from its bot to call the API: the bot token
 * and the API base URL. A `Discord.Bot` passed as `bot` satisfies it.
 */
export interface BotCredentials {
  /** The bot token, from the Developer Portal (Bot → Reset Token). */
  readonly token: Redacted.Redacted<string>;
  /** Discord API base URL. */
  readonly apiBaseUrl?: string;
}

class MissingBot extends Data.TaggedError("Discord.MissingBot")<{ readonly message: string }> {}

/**
 * The default `Credentials` every Discord provider is built with. Each
 * lifecycle call provides its own bot's credentials over it (see
 * {@link withBots}), so reaching this is a provider bug.
 */
export const noAmbientCredentials = Layer.succeed(
  Credentials,
  Effect.die(
    new MissingBot({
      message:
        "A Discord call ran without a bot. Discord resources take their token from the `bot` prop.",
    }),
  ),
);

/** Credentials for one bot's calls. */
export const botCredentials = (bot: BotCredentials) =>
  Layer.succeed(
    Credentials,
    Effect.succeed({
      token: bot.token,
      tokenType: "Bot" as const,
      apiBaseUrl: bot.apiBaseUrl || DEFAULT_API_BASE_URL,
    }),
  );

const withBot =
  (bot: BotCredentials | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    bot === undefined ? effect : effect.pipe(Effect.provide(botCredentials(bot)));

/**
 * Run every lifecycle call of a provider with the credentials of the bot its
 * props name (`botOf`): `reconcile` from the new props, `read` and `delete`
 * from the old ones, `lookup` from the lookup props. Discord has no ambient
 * credentials, which lets one stack manage several bots; it also means `list`
 * finds nothing, so account-wide teardown doesn't reach Discord.
 */
export const withBots = <S extends object>(
  service: S,
  botOf: (props: any) => BotCredentials | undefined,
): S => {
  const s = service as Record<string, any>;
  const wrap = (op: string, pick: (args: any) => unknown) =>
    s[op] === undefined
      ? {}
      : {
          [op]: (args: any) => {
            const props = pick(args);
            const bot = props ? botOf(props) : undefined;
            // The provider's own operation with its own args: the wrapper only
            // provides Credentials, and `S` keeps the declared types.
            return withBot(bot)(s[op](args) as Effect.Effect<unknown, never, Credentials>);
          },
        };
  return {
    ...service,
    ...wrap("reconcile", (args) => args.news),
    ...wrap("read", (args) => args.olds),
    ...wrap("delete", (args) => args.olds),
    ...wrap("lookup", (props) => props),
    list: () => Effect.succeed([]),
  } as S;
};

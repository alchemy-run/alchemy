import type * as discord from "@distilled.cloud/discord/discord";
import type { HandlerRequirements } from "alchemy/Runtime/HandlerRequirements";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { WebhookEventType } from "./EventWebhook.ts";
import type { Providers } from "./Providers.ts";

/**
 * The `data` of each webhook event type
 * (https://discord.com/developers/docs/events/webhook-events#event-types).
 */
export interface WebhookEventData {
  /** The app was installed to a server or a user account. */
  APPLICATION_AUTHORIZED: {
    /** 0 a server install, 1 a user install. */
    readonly integration_type?: 0 | 1;
    /** Who installed it. */
    readonly user: discord.UserResponse;
    /** OAuth2 scopes granted. */
    readonly scopes: ReadonlyArray<string>;
    /** The server, for a server install. */
    readonly guild?: discord.GuildResponse;
  };
  /** A user removed the app from their account. */
  APPLICATION_DEAUTHORIZED: { readonly user: discord.UserResponse };
  /** An entitlement was created (a purchase, or a test entitlement). */
  ENTITLEMENT_CREATE: discord.EntitlementResponse;
  /** An entitlement changed (for example, a subscription renewed). */
  ENTITLEMENT_UPDATE: discord.EntitlementResponse;
  /** An entitlement was deleted. */
  ENTITLEMENT_DELETE: discord.EntitlementResponse;
  /** A user enrolled in one of the app's Quests (Discord doesn't document its shape yet). */
  QUEST_USER_ENROLLMENT: unknown;
  /** A message was sent in a lobby. */
  LOBBY_MESSAGE_CREATE: discord.LobbyMessageResponse;
  /** A lobby message was edited. */
  LOBBY_MESSAGE_UPDATE: discord.LobbyMessageResponse;
  /** A lobby message was deleted. */
  LOBBY_MESSAGE_DELETE: { readonly id: string; readonly lobby_id: string };
  /** A user sent the game a direct message. */
  GAME_DIRECT_MESSAGE_CREATE: discord.MessageResponse;
  /** A game direct message was edited. */
  GAME_DIRECT_MESSAGE_UPDATE: discord.MessageResponse;
  /** A game direct message was deleted. */
  GAME_DIRECT_MESSAGE_DELETE: { readonly id: string; readonly channel_id: string };
}

/**
 * One webhook event Discord delivered
 * (https://discord.com/developers/docs/events/webhook-events#event-body-object).
 * A union over the subscribed types, so checking `type` narrows `data`.
 */
export type WebhookEvent<T extends WebhookEventType = WebhookEventType> = {
  readonly [K in T]: {
    /** Event type, e.g. `APPLICATION_AUTHORIZED`. */
    readonly type: K;
    /** When it happened, ISO 8601. */
    readonly timestamp: string;
    /** The event's data; see {@link WebhookEventData}. */
    readonly data: WebhookEventData[K];
  };
}[T];

export interface WebhookEventsProps<T extends WebhookEventType = WebhookEventType> {
  /** Events to subscribe to. */
  types: ReadonlyArray<T>;
  /**
   * Path on the host Discord delivers to.
   * @default "/__alchemy/discord/events"
   */
  path?: string;
}

/**
 * Receive the application's webhook events (installs, deauthorizations,
 * entitlements, quests, lobby and game DM messages) on the host this runs in.
 *
 * Deploying it registers `${host.url}${path}` as the application's event
 * webhook URL with the selected types. Every delivery is verified against the
 * application's public key. The handler runs once per event; Discord expects
 * a 204 within 3 seconds and retries otherwise. Provide
 * `Discord.WebhookEventsLive`.
 *
 * ### Reacting to Installs
 * **Example:** Log installs and removals
 * ```typescript
 * yield* Discord.consumeWebhookEvents(
 *   { types: ["APPLICATION_AUTHORIZED", "APPLICATION_DEAUTHORIZED"] },
 *   (event) =>
 *     event.type === "APPLICATION_AUTHORIZED"
 *       ? Effect.log(`installed by ${event.data.user.username} in ${event.data.guild?.name ?? "a DM"}`)
 *       : Effect.log(`removed by ${event.data.user.username}`),
 * );
 * ```
 *
 * @binding
 * @product Interaction
 */
export const consumeWebhookEvents = <const T extends WebhookEventType, Req = never>(
  props: WebhookEventsProps<T>,
  handler: (event: WebhookEvent<T>) => Effect.Effect<void, never, Req | Providers>,
): Effect.Effect<void, never, WebhookEvents | HandlerRequirements<Req>> =>
  WebhookEvents.use((source) =>
    source(props, handler as (event: WebhookEvent) => Effect.Effect<void, never, Req | Providers>),
  );

export type WebhookEventsService = <Req = never>(
  props: WebhookEventsProps,
  handler: (event: WebhookEvent) => Effect.Effect<void, never, Req | Providers>,
) => Effect.Effect<void, never, HandlerRequirements<Req>>;

export class WebhookEvents extends Context.Service<WebhookEvents, WebhookEventsService>()(
  "Discord.WebhookEvents",
) {}

export const webhookEventsPath = (props: { path?: string }) =>
  props.path ?? "/__alchemy/discord/events";

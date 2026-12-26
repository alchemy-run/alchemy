import {
  webhooksCreateWebhookEndpoint,
  webhooksDeleteWebhookEndpoint,
  webhooksGetWebhookEndpoint,
  webhooksListWebhookEndpoints,
  webhooksResetWebhookEndpointSecret,
  webhooksUpdateWebhookEndpoint,
  type WebhookEndpoint as PolarWebhookEndpoint,
  type WebhookEventType,
} from "@distilled.cloud/polar";
import { Unowned } from "alchemy/AdoptPolicy";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { collectAll, jsonEqual } from "./internal/Owned.ts";
import type { Providers } from "./Providers.ts";

export type { WebhookEventType } from "@distilled.cloud/polar";

/** The payload version Polar sends. */
export type WebhookApiVersion = "2026-04" | "2026-10" | "2027-01";

export interface WebhookEndpointProps {
  /** HTTPS URL Polar POSTs events to. */
  url: string;
  /** The events to deliver, e.g. `["order.paid", "subscription.active"]`. */
  events: WebhookEventType[];
  /**
   * Name shown in the dashboard. If omitted, a unique name starting with
   * `alchemy-` is generated from the stack, stage, and logical id. Polar
   * endpoints carry no metadata, so that name is how Alchemy recognises the
   * endpoints it owns when state is lost and when nuking an account.
   */
  name?: string;
  /**
   * `raw` delivers JSON signed with Standard Webhooks; `discord` and `slack`
   * format each event as a chat message for an incoming-webhook URL.
   * @default "raw"
   */
  format?: "raw" | "discord" | "slack";
  /**
   * Payload version, pinned so a new Polar release doesn't change what your
   * handler receives.
   * @default "2027-01"
   */
  apiVersion?: WebhookApiVersion;
  /**
   * Whether Polar delivers events.
   * @default true
   */
  enabled?: boolean;
}

export type WebhookEndpoint = Resource<
  "Polar.WebhookEndpoint",
  WebhookEndpointProps,
  {
    /** Polar webhook endpoint id. */
    id: string;
    /** Delivery URL. */
    url: string;
    /** Name shown in the dashboard. */
    name: string;
    /** Subscribed events. */
    events: WebhookEventType[];
    /** Payload format. */
    format: string;
    /** Payload version. */
    apiVersion: string;
    /** Whether deliveries are on. */
    enabled: boolean;
    /**
     * Signing secret for verifying deliveries (Standard Webhooks). Polar
     * returns it only when it creates the endpoint, so it is kept in state,
     * and is `undefined` on an endpoint you looked up or adopted.
     */
    secret: Redacted.Redacted<string> | undefined;
    /** Organization the endpoint belongs to. */
    organizationId: string;
  },
  never,
  Providers,
  WebhookEndpointLookup
>;

/** Props for {@link WebhookEndpoint.lookup}: find an endpoint this stack doesn't manage. */
export interface WebhookEndpointLookup {
  /** Polar webhook endpoint id. */
  id: string;
}

/**
 * A Polar Webhook Endpoint — Polar POSTs the events you pick to a URL,
 * signed with the endpoint's `secret` per the Standard Webhooks spec.
 *
 * To handle events in a Worker or Lambda, use `Polar.consumeEvents`, which
 * creates the endpoint for the host and verifies each delivery for you.
 * Declare a `WebhookEndpoint` yourself to send events elsewhere, such as a
 * Discord or Slack channel.
 *
 * Every field updates in place and the secret stays the same. Polar returns
 * the secret only when it creates the endpoint, so an endpoint you look up or
 * adopt has no `secret`.
 *
 * @see https://polar.sh/docs/integrate/webhooks/endpoints
 *
 * ### Receiving events
 * **Example:** Orders and subscriptions to your API
 * ```typescript
 * const hook = yield* Polar.WebhookEndpoint("Billing", {
 *   url: "https://api.example.com/webhooks/polar",
 *   events: ["order.paid", "subscription.active", "subscription.canceled"],
 * });
 * // verify deliveries with hook.secret
 * ```
 *
 * ### Chat notifications
 * **Example:** New orders in a Discord channel
 * ```typescript
 * const sales = yield* Polar.WebhookEndpoint("SalesChannel", {
 *   url: discordWebhookUrl,
 *   format: "discord",
 *   events: ["order.paid"],
 * });
 * ```
 *
 * @resource
 * @product Webhook
 */
export const WebhookEndpoint = Resource<WebhookEndpoint>("Polar.WebhookEndpoint");

const NAME_MAX_LENGTH = 64;

/**
 * Endpoints carry no metadata, so a generated name is the ownership mark:
 * `alchemy-` followed by the stack, logical id, stage, and instance suffix.
 * `list` (and so `alchemy unsafe nuke`) only returns endpoints named this way.
 */
const OWNED_PREFIX = "alchemy-";

const generatedName = Effect.fn(function* (id: string) {
  const name = yield* createPhysicalName({ id, maxLength: NAME_MAX_LENGTH - OWNED_PREFIX.length });
  return `${OWNED_PREFIX}${name}`;
});

const toAttrs = (
  endpoint: Omit<PolarWebhookEndpoint, "secret">,
  secret: Redacted.Redacted<string> | undefined,
) => ({
  id: endpoint.id,
  url: endpoint.url,
  name: endpoint.name ?? "",
  events: [...endpoint.events] as WebhookEventType[],
  format: endpoint.format,
  apiVersion: endpoint.api_version,
  enabled: endpoint.enabled,
  secret,
  organizationId: endpoint.organization_id,
});

const getById = (id: string) =>
  webhooksGetWebhookEndpoint({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const findByName = (name: string) =>
  webhooksListWebhookEndpoints.items({ limit: 100 }).pipe(
    Stream.filter((endpoint) => endpoint.name === name),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
  );

const observe = Effect.fn(function* (name: string, id: string | undefined) {
  if (id !== undefined) {
    const byId = yield* getById(id);
    if (byId !== undefined) return byId;
  }
  return yield* findByName(name);
});

export const WebhookEndpointProvider = () =>
  Provider.succeed(WebhookEndpoint, {
    stables: ["id", "organizationId", "secret"],

    // Releases before this one dropped the secret from state on an update. For
    // an endpoint only Alchemy uses, plan the update that issues a new one.
    diff: Effect.fn(function* ({ id, output }) {
      if (output === undefined || output.secret !== undefined) return undefined;
      if (output.name !== (yield* generatedName(id))) return undefined;
      return { action: "update", stables: ["id", "organizationId"] } as const;
    }),

    lookup: Effect.fn(function* ({ id }) {
      const endpoint = yield* getById(id);
      return endpoint === undefined ? undefined : toAttrs(endpoint, undefined);
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const generated = yield* generatedName(id);
      const endpoint = yield* observe(olds?.name ?? output?.name ?? generated, output?.id);
      if (endpoint === undefined) return undefined;
      const attrs = toAttrs(endpoint, output?.secret);
      // Only a generated name proves the endpoint is ours.
      return output !== undefined || endpoint.name === generated ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const endpoints = yield* collectAll(webhooksListWebhookEndpoints.items({ limit: 100 }));
      return endpoints
        .filter((endpoint) => endpoint.name?.startsWith(OWNED_PREFIX))
        .map((endpoint) => toAttrs(endpoint, undefined));
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const generated = yield* generatedName(id);
      const name = news.name ?? output?.name ?? generated;
      const desired = {
        url: news.url,
        name,
        events: news.events,
        format: news.format ?? "raw",
        api_version: news.apiVersion ?? "2027-01",
      };
      const enabled = news.enabled ?? true;

      let endpoint: Omit<PolarWebhookEndpoint, "secret"> | undefined = yield* observe(
        name,
        output?.id,
      );
      let secret = output?.secret;
      if (endpoint === undefined) {
        const created = yield* webhooksCreateWebhookEndpoint(desired);
        endpoint = created;
        secret = created.secret;
      } else if (secret === undefined && endpoint.name === generated) {
        // Ours, but its secret never reached state (an interrupted create) or
        // was lost from it. Polar can't return it again, only replace it. An
        // endpoint under a name you chose keeps its secret: others may use it.
        secret = (yield* webhooksResetWebhookEndpointSecret({ id: endpoint.id })).secret;
      }

      const changed =
        endpoint.url !== desired.url ||
        endpoint.name !== desired.name ||
        !jsonEqual([...endpoint.events].sort(), [...desired.events].sort()) ||
        endpoint.format !== desired.format ||
        endpoint.api_version !== desired.api_version ||
        endpoint.enabled !== enabled;
      if (!changed) return toAttrs(endpoint, secret);
      return toAttrs(
        yield* webhooksUpdateWebhookEndpoint({ id: endpoint.id, ...desired, enabled }),
        secret,
      );
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* webhooksDeleteWebhookEndpoint({ id: output.id }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });

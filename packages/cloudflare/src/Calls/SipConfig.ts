import { fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
import * as calls from "@distilled.cloud/cloudflare/realtime";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import type { Providers } from "../Providers.ts";

const TypeId = "Cloudflare.Calls.SipConfig" as const;
type TypeId = typeof TypeId;

export type SipConfigProps = {
  /**
   * The Realtime SFU app that receives the calls (`app.appId`). The caller's
   * audio is published into this app, and the tracks the caller hears must
   * be published in it. Changing the app triggers a replacement.
   */
  appId: string;
  /**
   * The app's secret (`app.secret`). The SIP API authenticates with it
   * instead of a Cloudflare API token.
   */
  appSecret: Redacted.Redacted<string>;
  /**
   * Name of the dial-in address, 1 to 128 bytes. Not unique and mutable in
   * place. If omitted, a unique name is generated from the app, stage, and
   * logical ID.
   * @default ${app}-${stage}-${id}
   */
  name?: string;
  /**
   * Where Cloudflare sends signed call events (`sip.incoming_call`,
   * `sip.call_connected`, `sip.call_ended`). Leave it out when a Worker
   * consumes the events with `Cloudflare.Calls.consumeSipEvents`, which
   * points the address at that Worker.
   */
  webhook?: {
    /**
     * HTTPS URL that receives the events, without credentials or a
     * fragment. Often a deployed Worker's URL.
     */
    url: string;
    /**
     * The HMAC-SHA256 key Cloudflare signs each event with: 64 lowercase
     * hexadecimal characters. If omitted, one is generated on first deploy
     * and kept in state.
     */
    signingSecret?: Redacted.Redacted<string>;
  };
};

export type SipConfigAttributes = {
  /**
   * Cloudflare-generated identifier of the dial-in address. Stable across
   * updates.
   */
  sipConfigId: string;
  /**
   * The Realtime SFU app the address belongs to.
   */
  appId: string;
  /**
   * The app's secret, which authenticates SIP API calls for this address.
   */
  appSecret: Redacted.Redacted<string>;
  /**
   * Name of the dial-in address.
   */
  name: string;
  /**
   * The address to give your SIP provider as the dial destination
   * (`sips:<username>@sip.rtc.live.cloudflare.com`). Append
   * `;destination=<value>` to route calls on one address.
   */
  sipUri: string;
  /**
   * Username for SIP digest authentication.
   */
  username: string;
  /**
   * Password for SIP digest authentication. Returned only when the address
   * is created; Alchemy keeps it in state.
   */
  password: Redacted.Redacted<string>;
  /**
   * URL that receives the signed call events.
   */
  webhookUrl: string;
  /**
   * The key Cloudflare signs each event with. Verify events against it.
   */
  signingSecret: Redacted.Redacted<string>;
  /**
   * Incremented by every update to the address.
   */
  version: number;
  /**
   * When the address was created, in Unix milliseconds.
   */
  createdAtMs: number;
  /**
   * When the address was last updated, in Unix milliseconds.
   */
  updatedAtMs: number;
};

/**
 * What a host that consumes the address's events contributes: the webhook
 * that reaches it. An address takes its webhook from the `webhook` prop or
 * from one binding, never both.
 */
export interface SipConfigBinding {
  webhook: {
    /** HTTPS URL of the host's event route. */
    url: string;
    /** The key the host verifies events with. */
    signingSecret: Redacted.Redacted<string>;
  };
}

export type SipConfig = Resource<
  TypeId,
  SipConfigProps,
  SipConfigAttributes,
  SipConfigBinding,
  Providers
>;

/**
 * The address has no webhook, or more than one: Cloudflare delivers call
 * events to exactly one URL.
 */
export class SipConfigWebhookError extends Data.TaggedError("SipConfigWebhookError")<{
  message: string;
}> {}

/**
 * A SIP dial-in address on a Cloudflare Realtime SFU app (beta).
 *
 * Point a phone number from a SIP provider (Twilio, Telnyx) at the address
 * and Cloudflare terminates the SIP call on its network: the caller's voice
 * is published into the app as an audio track, and your backend chooses the
 * tracks mixed back to the phone. Cloudflare sends signed events to the
 * address's webhook while the phone rings; a Worker receives them with
 * `Cloudflare.Calls.consumeSipEvents` and answers with
 * `Cloudflare.Calls.ControlSipCalls`.
 *
 * The name and the webhook are mutable in place. An app holds up to 10
 * addresses by default.
 *
 * ### Creating a Dial-in Address
 * **Example:** An address a Worker answers
 * ```typescript
 * const app = yield* Cloudflare.Calls.App("Phone", {});
 *
 * // No webhook: the Worker that consumes the events supplies it.
 * const line = yield* Cloudflare.Calls.SipConfig("SupportLine", {
 *   appId: app.appId,
 *   appSecret: app.secret,
 * });
 * ```
 *
 * **Example:** Send call events to your own backend
 * ```typescript
 * const line = yield* Cloudflare.Calls.SipConfig("SupportLine", {
 *   appId: app.appId,
 *   appSecret: app.secret,
 *   webhook: { url: "https://example.com/webhooks/sip" },
 * });
 * // Verify each event against the generated key.
 * const signingSecret = line.signingSecret; // Redacted<string>
 * ```
 *
 * **Example:** Bring your own signing secret
 * ```typescript
 * const line = yield* Cloudflare.Calls.SipConfig("SupportLine", {
 *   appId: app.appId,
 *   appSecret: app.secret,
 *   name: "Support line",
 *   webhook: {
 *     url: "https://example.com/webhooks/sip",
 *     // 64 lowercase hexadecimal characters, e.g. `openssl rand -hex 32`
 *     signingSecret: yield* Config.redacted("SIP_SIGNING_SECRET"),
 *   },
 * });
 * ```
 *
 * ### Connecting a SIP Provider
 * **Example:** The address and credentials your provider dials
 * ```typescript
 * // Route your phone number to `sipUri` and use `username` / `password`
 * // for SIP digest authentication.
 * const sipUri = line.sipUri; // sips:<username>@sip.rtc.live.cloudflare.com
 * const username = line.username;
 * const password = line.password; // Redacted<string>
 * ```
 *
 * @see https://developers.cloudflare.com/realtime/sfu/features/sip/
 *
 * @resource
 * @product Calls
 * @category Media
 */
export const SipConfig = Resource<SipConfig>(TypeId);

/**
 * Returns true if the given value is a SipConfig resource.
 */
export const isSipConfig = (value: unknown): value is SipConfig =>
  Predicate.hasProperty(value, "Type") && value.Type === TypeId;

export const SipConfigProvider = () =>
  Provider.succeed(SipConfig, {
    stables: ["sipConfigId", "appId", "sipUri", "username", "createdAtMs"],
    diff: Effect.fn(function* ({ news, output }) {
      if (!isResolved(news)) return undefined;
      // The app is a path parameter: an address cannot move between apps.
      if (output !== undefined && output.appId !== news.appId) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),
    read: Effect.fn(function* ({ output }) {
      // The SIP password is returned only at creation time, so an address
      // cannot be re-hydrated without prior state.
      if (!output?.sipConfigId) return undefined;
      const observed = yield* getConfig(output.appId, output.appSecret, output.sipConfigId);
      return observed ? toAttributes(observed, output) : undefined;
    }),
    reconcile: Effect.fn(function* ({ id, news, output, bindings }) {
      const appId = news.appId;
      const appSecret = news.appSecret;
      const name = news.name ?? (yield* createPhysicalName({ id, lowercase: true }));
      const desired = yield* desiredWebhook(id, news, bindings);

      // Observe — the id cached on `output` is a hint, not a guarantee: a
      // missing address falls through and is created again.
      const observed = output?.sipConfigId
        ? yield* getConfig(appId, appSecret, output.sipConfigId)
        : undefined;

      // An address always has a webhook. With none declared, an existing
      // address keeps the one it has. Under `alchemy dev` the Worker that
      // consumes the events is on localhost, which Cloudflare can't reach,
      // so a new address is parked: it exists and can be dialed, and its
      // calls ring unanswered until a deploy points it at the Worker.
      const dev = Option.match(yield* Effect.serviceOption(AlchemyContext), {
        onNone: () => false,
        onSome: (context) => context.dev,
      });
      const url = desired?.url ?? observed?.webhook.url ?? (dev ? PARKED_WEBHOOK_URL : undefined);
      if (url === undefined) {
        return yield* new SipConfigWebhookError({
          message: `SipConfig '${id}' has no webhook. Set \`webhook\`, or consume its events from a Worker with Cloudflare.Calls.consumeSipEvents.`,
        });
      }
      if (url === PARKED_WEBHOOK_URL && !observed) {
        yield* Effect.logWarning(
          `SipConfig '${id}' is parked under alchemy dev: Cloudflare can't deliver call events to localhost, so calls to it ring unanswered. Deploy to point it at the Worker.`,
        );
      }
      // Cloudflare never returns the signing secret, so the one in state is
      // the only record of what the address signs with.
      const signingSecret =
        desired?.signingSecret ?? output?.signingSecret ?? (yield* generateSigningSecret);
      const webhook = { url, signingSecret };

      if (!observed || !output) {
        // Ensure — names are not unique, so there is no AlreadyExists race.
        const created = yield* calls
          .createSipConfig({ appId, name, webhook })
          .pipe(withAppSecret(appSecret));
        return toAttributes(created, { appSecret, signingSecret, password: created.password });
      }

      // Sync — send only what differs. A webhook change always carries both
      // the URL and the secret.
      const renamed = observed.name !== name;
      const rewired =
        observed.webhook.url !== url || reveal(output.signingSecret) !== reveal(signingSecret);
      const kept = { appSecret, signingSecret, password: output.password };
      if (!renamed && !rewired) return toAttributes(observed, kept);
      const updated = yield* calls
        .updateSipConfig({
          appId,
          sipConfigId: observed.id,
          ...(renamed ? { name } : {}),
          ...(rewired ? { webhook } : {}),
        })
        .pipe(withAppSecret(appSecret));
      return toAttributes(updated, kept);
    }),
    // No `list`: the SIP API authenticates with each app's own secret, which
    // Cloudflare returns only when the app is created, so nothing can
    // enumerate an account's addresses. `alchemy unsafe nuke` removes them
    // by deleting their apps (`Cloudflare.Calls.App` is listed): an app's
    // addresses answer `SipNotFound` once it is gone.
    delete: Effect.fn(function* ({ output }) {
      // Deleting an absent address answers 204; `SipNotFound` means the app
      // itself is gone, and its addresses with it.
      yield* calls.deleteSipConfig({ appId: output.appId, sipConfigId: output.sipConfigId }).pipe(
        withAppSecret(output.appSecret),
        Effect.catchTag("SipNotFound", () => Effect.void),
      );
    }),
  });

/**
 * The webhook of an address created under `alchemy dev` with nothing to
 * deliver to: a reserved name (RFC 6761) that never resolves.
 */
export const PARKED_WEBHOOK_URL = "https://sip-events.alchemy.invalid/";

/**
 * Run a SIP API call as the app: the API authenticates with the App Secret
 * as the bearer token, not with the account's Cloudflare credentials.
 */
export const withAppSecret = (appSecret: Redacted.Redacted<string>) =>
  Effect.provide(fromApiToken({ apiToken: appSecret }));

/**
 * The one webhook the address delivers to: the `webhook` prop, or the one a
 * consuming host bound. `undefined` when neither is declared.
 */
const desiredWebhook = (
  id: string,
  news: SipConfigProps,
  bindings: ReadonlyArray<{ data: SipConfigBinding }>,
): Effect.Effect<SipConfigProps["webhook"], SipConfigWebhookError> => {
  const webhooks = [
    ...(news.webhook ? [news.webhook] : []),
    ...bindings.map((binding) => binding.data.webhook),
  ];
  if (webhooks.length <= 1) return Effect.succeed(webhooks[0]);
  return Effect.fail(
    new SipConfigWebhookError({
      message: `SipConfig '${id}' has ${webhooks.length} webhooks. Cloudflare delivers an address's events to one URL: set \`webhook\` or consume its events from one Worker, not both.`,
    }),
  );
};

/** A webhook signing secret: 64 lowercase hexadecimal characters. */
const generateSigningSecret = Effect.sync(() =>
  Redacted.make(
    Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  ),
);

/** Read an address by id, mapping "gone" (`SipNotFound`) to `undefined`. */
const getConfig = (appId: string, appSecret: Redacted.Redacted<string>, sipConfigId: string) =>
  calls.getSipConfig({ appId, sipConfigId }).pipe(
    withAppSecret(appSecret),
    Effect.catchTag("SipNotFound", () => Effect.undefined),
  );

const toAttributes = (
  config: calls.GetSipConfigResponse,
  secrets: Pick<SipConfigAttributes, "appSecret" | "signingSecret" | "password">,
): SipConfigAttributes => ({
  sipConfigId: config.id,
  appId: config.appId,
  appSecret: secrets.appSecret,
  name: config.name,
  sipUri: config.sipUri,
  username: config.username,
  password: secrets.password,
  webhookUrl: config.webhook.url,
  signingSecret: secrets.signingSecret,
  version: config.version,
  createdAtMs: config.createdAtMs,
  updatedAtMs: config.updatedAtMs,
});

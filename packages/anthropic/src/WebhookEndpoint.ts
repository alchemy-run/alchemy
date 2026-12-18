import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { asOAuth } from "./Credentials.ts";
import {
  FeatureUnavailable,
  isGeneratedName,
  jsonEqual,
  physicalName,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Every organization webhook request names this beta. */
const WEBHOOKS_BETA = ["webhooks-2026-10-07"];

/** An event an organization webhook endpoint can be sent. */
export type WebhookEvent =
  | "external_key.failed"
  | "external_key.recovered"
  | "external_storage.failed"
  | "external_storage.recovered"
  | "user_profile.enforcement_action_opened"
  | "user_profile.enforcement_action_resolved"
  | "user_profile.program_status_updated"
  | (string & {});

export interface WebhookEndpointProps {
  /**
   * The endpoint's name. If omitted, a unique name is generated from the
   * stack, stage and logical ID. Renaming updates it in place.
   */
  name?: string;
  /** What the endpoint is for. */
  description?: string;
  /** The HTTPS URL events are sent to. */
  url: string;
  /** The events to send. At least one. */
  events: WebhookEvent[];
  /**
   * Whether events are being sent. A disabled endpoint keeps its
   * configuration and receives nothing.
   * @default true
   */
  enabled?: boolean;
  /**
   * Change this value to get a new signing secret: the old one stops
   * verifying, and `signingSecret` is the new one. Any string does; a date
   * reads well.
   */
  secretRotation?: string;
}

export interface WebhookEndpointAttributes {
  /** The endpoint's id. */
  webhookEndpointId: string;
  /** The endpoint's name. */
  name: string;
  /** The URL events are sent to. */
  url: string;
  /** Whether events are being sent. */
  enabled: boolean;
  /**
   * The secret each delivery is signed with: verify a request's signature
   * with it before trusting the event. The API shows it once, when the
   * endpoint is created or the secret is regenerated.
   */
  signingSecret: Redacted.Redacted<string>;
}

export interface WebhookEndpoint extends Resource<
  "Anthropic.WebhookEndpoint",
  WebhookEndpointProps,
  WebhookEndpointAttributes,
  never,
  Providers
> {}

/**
 * An organization webhook endpoint: a URL Anthropic calls when something
 * happens in your organization, such as an end user being restricted or an
 * external key failing.
 *
 * Each delivery is signed. Give `signingSecret` to the service that
 * receives it, and reject a request whose signature does not verify.
 *
 * Managing endpoints takes an OAuth access token with the `org:admin` scope
 * (`authToken` in the Anthropic profile, or `ANTHROPIC_AUTH_TOKEN`).
 *
 * :::caution
 * The API shows the signing secret once. An endpoint adopted from outside
 * the stack has no known secret: set `secretRotation` to issue a new one.
 * :::
 * @see https://platform.claude.com/docs/en/manage-claude/admin-api-keys#sign-in-for-organization-webhooks
 *
 * ### Receiving events
 * **Example:** Tell your app when an end user is restricted
 * ```typescript
 * const endpoint = yield* Anthropic.WebhookEndpoint("Enforcement", {
 *   url: "https://api.example.com/webhooks/anthropic",
 *   events: [
 *     "user_profile.enforcement_action_opened",
 *     "user_profile.enforcement_action_resolved",
 *   ],
 * });
 * ```
 *
 * ### Rotating the signing secret
 * **Example:** Issue a new secret and retire the old one
 * ```typescript
 * const endpoint = yield* Anthropic.WebhookEndpoint("Enforcement", {
 *   url: "https://api.example.com/webhooks/anthropic",
 *   events: ["user_profile.enforcement_action_opened"],
 *   secretRotation: "2026-06-01",
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const WebhookEndpoint = Resource<WebhookEndpoint>("Anthropic.WebhookEndpoint");

type Endpoint = organizations.BetaOrganizationWebhookEndpoint;

const toAttributes = (
  endpoint: Pick<Endpoint, "id" | "name" | "url" | "state">,
  signingSecret: Redacted.Redacted<string>,
): WebhookEndpointAttributes => ({
  webhookEndpointId: endpoint.id,
  name: endpoint.name,
  url: endpoint.url,
  enabled: endpoint.state === "enabled",
  signingSecret,
});

const observeEndpoint = (webhookEndpointId: string) =>
  organizations
    .getOrganizationWebhookEndpoint({
      webhook_endpoint_id: webhookEndpointId,
      anthropicBeta: WEBHOOKS_BETA,
    })
    .pipe(
      Effect.map((endpoint): Endpoint | undefined => endpoint),
      Effect.catchTag("NotFound", () => Effect.as(confirmGone, undefined)),
      asOAuth,
    );

/**
 * Whether an endpoint that answered `NotFound` is gone: a credential that
 * may not manage webhooks answers the same for the whole list.
 */
const confirmGone = organizations.listOrganizationWebhookEndpoints
  .items({ anthropicBeta: WEBHOOKS_BETA })
  .pipe(
    Stream.take(1),
    Stream.runDrain,
    Effect.catchTag("NotFound", () =>
      Effect.fail(
        new FeatureUnavailable({
          message:
            "Organization webhooks are not available to this credential, so its endpoints cannot be read.",
        }),
      ),
    ),
  );

const findByName = (name: string) =>
  organizations.listOrganizationWebhookEndpoints.items({ anthropicBeta: WEBHOOKS_BETA }).pipe(
    Stream.filter((endpoint) => endpoint.name === name),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asOAuth,
  );

/** An endpoint whose secret was shown before this stack knew of it. */
const UNKNOWN_SECRET = Redacted.make("");

export const WebhookEndpointProvider = () =>
  Provider.effect(
    WebhookEndpoint,
    Effect.gen(function* () {
      return {
        stables: ["webhookEndpointId"],
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const endpoint =
            output !== undefined
              ? yield* observeEndpoint(output.webhookEndpointId)
              : yield* findByName(name);
          if (endpoint === undefined) return undefined;
          const attrs = toAttributes(endpoint, output?.signingSecret ?? UNKNOWN_SECRET);
          // An endpoint has no metadata to stamp: one this stack has no
          // record of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, olds, output, session }) {
          const name = yield* physicalName(id, news.name);
          const state = (news.enabled ?? true) ? "enabled" : "disabled";
          const events = [...news.events].sort();

          // Observe — the id in state, else the endpoint of this name.
          const observed =
            output !== undefined
              ? yield* observeEndpoint(output.webhookEndpointId)
              : yield* findByName(name);

          // Ensure — creating is the one time the API shows the secret.
          let secret = output?.signingSecret ?? UNKNOWN_SECRET;
          let endpoint: Pick<Endpoint, "id" | "name" | "url" | "state" | "description"> & {
            readonly enabled_events: ReadonlyArray<string>;
          };
          if (observed === undefined) {
            yield* session.note(`Creating webhook endpoint ${name}...`);
            const created = yield* organizations
              .createOrganizationWebhookEndpoint({
                name,
                description: news.description,
                url: news.url,
                enabled_events: events,
                anthropicBeta: WEBHOOKS_BETA,
              })
              .pipe(asOAuth);
            secret = created.signing_secret;
            endpoint = created;
          } else {
            endpoint = observed;
          }

          // Sync — every setting, against what the API reports.
          if (
            endpoint.name !== name ||
            endpoint.url !== news.url ||
            endpoint.state !== state ||
            endpoint.description !== (news.description ?? "") ||
            !jsonEqual([...endpoint.enabled_events].sort(), events)
          ) {
            endpoint = yield* organizations
              .updateOrganizationWebhookEndpoint({
                webhook_endpoint_id: endpoint.id,
                name,
                description: news.description ?? "",
                url: news.url,
                enabled_events: events,
                state,
                anthropicBeta: WEBHOOKS_BETA,
              })
              .pipe(asOAuth);
          }

          // Sync — a changed `secretRotation` on an endpoint this stack
          // already had is a request for a new secret.
          if (
            olds !== undefined &&
            observed !== undefined &&
            olds.secretRotation !== news.secretRotation
          ) {
            yield* session.note(`Regenerating the signing secret of ${name}...`);
            const regenerated = yield* organizations
              .regenerateOrganizationWebhookEndpointSigningSecret({
                webhook_endpoint_id: endpoint.id,
                anthropicBeta: WEBHOOKS_BETA,
              })
              .pipe(asOAuth);
            secret = regenerated.signing_secret;
          }
          return toAttributes(endpoint, secret);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations
            .deleteOrganizationWebhookEndpoint({
              webhook_endpoint_id: output.webhookEndpointId,
              anthropicBeta: WEBHOOKS_BETA,
            })
            .pipe(
              Effect.catchTag("NotFound", () => confirmGone),
              asOAuth,
            );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(
            organizations.listOrganizationWebhookEndpoints.items({ anthropicBeta: WEBHOOKS_BETA }),
          ).pipe(asOAuth);
          return Array.from(all)
            .filter((endpoint) => isGeneratedName(endpoint.name))
            .map((endpoint) => toAttributes(endpoint, UNKNOWN_SECRET));
        }),
      };
    }),
  );

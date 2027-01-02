import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import type { Providers } from "./Providers.ts";

export {
  constructEvent,
  DaytonaWebhookPayloadParseError,
  DaytonaWebhookSignatureError,
  isWebhookEventType,
  verifySignature,
  WEBHOOK_EVENT_TYPES,
  type WebhookEvent,
  type WebhookEventType,
} from "@distilled.cloud/daytona/v2/Webhooks";

export interface WebhooksProps {
  /**
   * Organization to enable webhooks for. Defaults to the credentials'
   * organization. Changing it replaces the resource.
   */
  organization?: Ref<OrganizationRef>;
}

export interface WebhooksAttributes {
  /** Organization ID. */
  orgId: string;
  /** Whether webhooks are initialized for the organization. */
  initialized: boolean;
  /** Whether the Svix application currently has at least one registered endpoint. */
  hasEndpoints: boolean;
  /** The Svix application ID Daytona delivers `v2.*` events through. */
  svixApplicationId: string | undefined;
}

export type Webhooks = Resource<
  "Daytona.Organizations.Webhooks",
  WebhooksProps,
  WebhooksAttributes,
  never,
  Providers
>;

/**
 * Enables Svix webhook delivery for a Daytona organization
 * (`POST /orgs/{org_id}/webhooks/initialize`). Once initialized, Daytona delivers the
 * 12 `v2.*` event types (`v2.sandbox.status_changed`, `v2.image.status_changed`,
 * `v2.snapshot.status_changed`, `v2.volume.status_changed`, `v2.wallet.*`, …),
 * which you can verify in any Worker or Function with `Daytona.constructEvent`.
 *
 * Webhooks cannot be disabled via the API, so destroying this resource leaves
 * delivery enabled.
 *
 * ### Enabling Organization Webhooks
 * **Example:** Enable webhook delivery
 * ```typescript
 * export const Events = Daytona.Webhooks("Events", {});
 * ```
 *
 * Add endpoints and pick event types in the Daytona portal; the API can't
 * create endpoints.
 *
 * ### Verifying a Delivery in a Worker
 * Delivery order isn't guaranteed, so order events by `occurred_at`, and drop
 * repeats by their `svix-id` header.
 *
 * **Example:** Verify the Svix signature and decode a `v2.*` event
 * ```typescript
 * import * as Option from "effect/Option";
 *
 * export default class Hooks extends Cloudflare.Worker<Hooks>()(
 *   "Hooks",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: reading the secret here binds it into the Worker
 *     const secret = yield* Config.Redacted("DAYTONA_WEBHOOK_SECRET"); // the endpoint's whsec_… secret
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const payload = yield* request.text;
 *         const event = yield* Daytona.constructEvent({ payload, headers: request.headers, secret });
 *         if (Option.isSome(event) && event.value.type === "v2.sandbox.status_changed") {
 *           yield* Effect.logInfo(`${event.value.sandbox.id} is ${event.value.sandbox.status}`);
 *         }
 *         return HttpServerResponse.empty({ status: 204 });
 *       }).pipe(Effect.orDie),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * @resource
 * @product Organization
 */
export const Webhooks = declarable<Webhooks>()(
  Resource<Webhooks>("Daytona.Organizations.Webhooks"),
);

const toAttributes = (w: organizations.WebhooksStatus): WebhooksAttributes => ({
  orgId: w.organization_id,
  initialized: w.initialized,
  hasEndpoints: w.has_endpoints,
  svixApplicationId: w.svix_application_id ?? undefined,
});

const cpAuth = withControlPlaneAuth("Daytona.Organizations.Webhooks");

export const WebhooksProvider = () =>
  Provider.effect(
    Webhooks,
    Effect.succeed({
      stables: ["orgId", "svixApplicationId"],
      nuke: { singleton: true },
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: move with it.
        const props = news as WebhooksProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output }) {
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        return yield* cpAuth(
          organizations.getOrganizationWebhooks({ org_id: orgId }).pipe(
            Effect.map((w) => (w.initialized ? toAttributes(w) : undefined)),
            Effect.catchTag(["NotFound", "WebhooksNotConfigured"], () => Effect.undefined),
          ),
        );
      }),
      reconcile: Effect.fn(function* ({ news }) {
        const orgId = yield* organizationIdFor(news.organization);
        const current = yield* cpAuth(
          organizations
            .getOrganizationWebhooks({ org_id: orgId })
            .pipe(Effect.catchTag(["NotFound", "WebhooksNotConfigured"], () => Effect.undefined)),
        );
        if (current !== undefined && current.initialized) {
          // Daytona checks for endpoints added in the portal only now and
          // then; ask it to check now, so `hasEndpoints` is current and a new
          // endpoint starts receiving events without waiting.
          yield* cpAuth(organizations.lookupOrganizationWebhookEndpoints({ org_id: orgId }));
          const refreshed = yield* cpAuth(organizations.getOrganizationWebhooks({ org_id: orgId }));
          return toAttributes(refreshed);
        }
        const created = yield* cpAuth(organizations.createOrganizationWebhooks({ org_id: orgId }));
        return toAttributes(created);
      }),
      delete: () => Effect.void,
    }),
  );

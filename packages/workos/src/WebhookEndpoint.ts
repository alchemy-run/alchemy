import * as workos from "@distilled.cloud/workos/workos";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { WorkosConflict } from "./Errors.ts";
import type { Providers } from "./Providers.ts";
import { catchNotFound, listAll, sameStrings } from "./Util.ts";

/**
 * Properties for creating or updating a WorkOS webhook endpoint.
 */
export interface WebhookEndpointProps {
  /** HTTPS URL WorkOS delivers events to. Must resolve to a public IP. */
  endpointUrl: string;
  /**
   * WorkOS event types to subscribe to (e.g. "user.created"). Kept as
   * plain strings: WorkOS adds events over time, and a closed union here
   * would break stacks on every addition.
   */
  events: readonly string[];
  /** Whether WorkOS delivers to this endpoint. Defaults to "enabled". */
  status?: "enabled" | "disabled";
}

/**
 * Output attributes of a deployed WorkOS webhook endpoint.
 */
export interface WebhookEndpointAttributes {
  /** WorkOS webhook endpoint id (we_...). */
  id: string;
  /** Delivery URL. */
  endpointUrl: string;
  /** Subscribed event types. */
  events: readonly string[];
  /** Whether WorkOS delivers to this endpoint. */
  status: "enabled" | "disabled";
  /**
   * Signing secret (whsec_...) used to verify deliveries. Returned by the
   * API on create; persisted in state like any other attribute, so treat
   * state files as sensitive.
   */
  secret: Redacted.Redacted<string>;
  /** Creation timestamp (ISO 8601), or "" when the API omits it. */
  createdAt: string;
  /** Last-update timestamp (ISO 8601), or "" when the API omits it. */
  updatedAt: string;
}

/**
 * Props for {@link WebhookEndpoint.lookup}: find a webhook endpoint this
 * stack doesn't manage by its delivery URL.
 */
export interface WebhookEndpointLookup {
  /** Delivery URL to find. */
  endpointUrl: string;
}

export type WebhookEndpoint = Resource<
  "WorkOS.WebhookEndpoint",
  WebhookEndpointProps,
  WebhookEndpointAttributes,
  never,
  Providers,
  WebhookEndpointLookup
>;

/**
 * A WorkOS webhook endpoint: an HTTPS URL WorkOS POSTs subscribed events to,
 * signed with the endpoint's `secret`.
 *
 * Adoption is by `endpointUrl` (list and match): declaring an endpoint whose
 * URL already exists in the WorkOS environment adopts it instead of
 * creating a duplicate. Changing `endpointUrl` updates the existing
 * endpoint in place, it does not replace it.
 *
 * ### Creating a Webhook Endpoint
 * **Example:** Deliver user and membership events to your API
 * ```typescript
 * const hook = yield* WorkOS.WebhookEndpoint("WorkosHook", {
 *   endpointUrl: "https://example.com/api/inbound/workos",
 *   events: ["user.created", "organization_membership.created"],
 * });
 * // hook.secret yields the whsec_... signing secret (an Output)
 * ```
 *
 * @resource
 */
export const WebhookEndpoint = Resource<WebhookEndpoint>("WorkOS.WebhookEndpoint");

const toAttributes = (
  api: workos.WebhookEndpointJson,
  fallbackSecret?: Redacted.Redacted<string>,
): WebhookEndpointAttributes => ({
  id: api.id ?? "",
  endpointUrl: api.endpoint_url ?? "",
  events: api.events ?? [],
  status: api.status ?? "enabled",
  secret: api.secret
    ? Redacted.isRedacted(api.secret)
      ? api.secret
      : Redacted.make(api.secret)
    : (fallbackSecret ?? Redacted.make("")),
  createdAt: api.created_at ?? "",
  updatedAt: api.updated_at ?? "",
});

const getById = (id: string) => catchNotFound(workos.GetWebhookEndpointsController({ id }));

const listEndpoints = () =>
  listAll((after) =>
    workos.ListWebhookEndpointsController({
      limit: 100,
      ...(after !== undefined ? { after } : {}),
    }),
  );

const findByUrl = (endpointUrl: string) =>
  Effect.map(listEndpoints(), (all) => all.find((e) => e.endpoint_url === endpointUrl));

export const WebhookEndpointProvider = () =>
  Provider.succeed(WebhookEndpoint, {
    stables: ["id", "secret"],

    read: Effect.fn(function* ({ output, olds }) {
      if (output?.id) {
        const found = yield* getById(output.id);
        return found ? toAttributes(found, output.secret) : undefined;
      }
      if (olds?.endpointUrl) {
        const found = yield* findByUrl(olds.endpointUrl);
        return found ? toAttributes(found) : undefined;
      }
      return undefined;
    }),

    lookup: ({ endpointUrl }) =>
      Effect.map(findByUrl(endpointUrl), (found) => (found ? toAttributes(found) : undefined)),

    list: () => Effect.map(listEndpoints(), (all) => all.map((e) => toAttributes(e))),

    reconcile: Effect.fn(function* ({ news, output }) {
      const desiredStatus = news.status ?? "enabled";

      // Resolve the existing endpoint: the one this stack created (by id),
      // or - for adoption and for creates whose state write was lost - the
      // one already carrying the desired URL. Never POST a duplicate.
      let existing = output?.id ? yield* getById(output.id) : undefined;
      if (!existing) {
        existing = yield* findByUrl(news.endpointUrl);
      }

      if (!existing) {
        existing = yield* workos.CreateWebhookEndpointsController({
          endpoint_url: news.endpointUrl,
          events: [...news.events],
        });
      }

      const id = existing.id;
      if (!id) {
        return yield* new WorkosConflict({
          message:
            "WorkOS returned a webhook endpoint without an id; cannot reconcile it. Re-run the deploy; if it persists, report the response shape upstream.",
        });
      }

      const patch: {
        endpoint_url?: string;
        events?: Array<string>;
        status?: "enabled" | "disabled";
      } = {};
      if (existing.endpoint_url !== news.endpointUrl) {
        patch.endpoint_url = news.endpointUrl;
      }
      if (!sameStrings(existing.events ?? [], news.events)) {
        patch.events = [...news.events];
      }
      if ((existing.status ?? "enabled") !== desiredStatus) {
        patch.status = desiredStatus;
      }

      let current = existing;
      if (Object.keys(patch).length > 0) {
        current = yield* workos.UpdateWebhookEndpointsController({ id, ...patch });
      }

      const attributes = toAttributes(current, output?.secret);
      if (!Redacted.value(attributes.secret)) {
        return yield* new WorkosConflict({
          message:
            "WorkOS webhook endpoint " +
            id +
            " exists but its signing secret is unavailable (the API only returns it on create, and this stack has no recorded copy). Delete the endpoint in the WorkOS dashboard or via destroy, then deploy again to recreate it with a recorded secret.",
        });
      }
      return attributes;
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* catchNotFound(workos.DeleteWebhookEndpointsController({ id: output.id }));
    }),
  });

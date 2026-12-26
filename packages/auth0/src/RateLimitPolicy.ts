import * as auth0 from "@distilled.cloud/auth0";
import * as policies from "@distilled.cloud/auth0/unstable/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { isAlchemyManaged } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** What a rate limit policy does once a consumer exceeds its limit. */
export type RateLimitPolicyConfiguration =
  | {
      /** Let every request through (no limit). */
      action: "allow";
    }
  | {
      /** Refuse requests over the limit (`block`), or only log them (`log`). */
      action: "block" | "log";
      /** Requests allowed per second. */
      limit: number;
    }
  | {
      /** Redirect requests over the limit. */
      action: "redirect";
      /** Requests allowed per second. */
      limit: number;
      /** The HTTPS URI requests over the limit are redirected to. */
      redirectUri: string;
    };

export interface RateLimitPolicyProps {
  /**
   * The API the policy protects. Changing it replaces the policy.
   * @default "oauth_authentication_api"
   */
  resource?: "oauth_authentication_api" | (string & {});
  /**
   * The kind of consumer the policy limits. Changing it replaces the policy.
   * @default "client"
   */
  consumer?: "client" | (string & {});
  /**
   * Which consumers the policy applies to: `client_id:<client_id>` for one
   * application (e.g. ``Output.interpolate`client_id:${app.clientId}` ``),
   * `client_id:<cimd_uri>` for one CIMD client, `cimd_clients`,
   * `third_party_clients`, or `default` for every consumer no other policy
   * targets. One policy per selector in the tenant. Changing it replaces
   * the policy.
   */
  consumerSelector: string;
  /** What to do once a consumer exceeds the limit. Updates in place. */
  configuration: RateLimitPolicyConfiguration;
}

export interface RateLimitPolicyAttributes {
  /** ID of the policy (`rlp_…`). */
  policyId: string;
  /** The API the policy protects. */
  resource: string;
  /** The kind of consumer the policy limits. */
  consumer: string;
  /** Which consumers the policy applies to. */
  consumerSelector: string;
  /** What to do once a consumer exceeds the limit. */
  configuration: RateLimitPolicyConfiguration;
}

export type RateLimitPolicy = Resource<
  "Auth0.RateLimitPolicy",
  RateLimitPolicyProps,
  RateLimitPolicyAttributes,
  never,
  Providers
>;

/**
 * A rate limit policy (Early Access): how many requests per second an
 * application may send to the Authentication API before Auth0 blocks,
 * logs or redirects them. A policy targets one application
 * (`client_id:<id>`), a category of clients (`third_party_clients`,
 * `cimd_clients`), or every client no other policy targets (`default`).
 *
 * The configuration updates in place; the resource, consumer and selector
 * identify the policy and replace it. A policy has no name or metadata:
 * Alchemy owns the policies in its state, and `alchemy nuke` lists only
 * the policies that target an application Alchemy created.
 *
 * @see https://auth0.com/docs/api/management/v2/rate-limit-policies/post-rate-limit-policies
 *
 * ### Limiting an application
 * **Example:** Log a machine-to-machine application's bursts
 * ```typescript
 * const worker = yield* Auth0.Client("Worker", { appType: "non_interactive" });
 * yield* Auth0.RateLimitPolicy("WorkerLimit", {
 *   consumerSelector: Output.interpolate`client_id:${worker.clientId}`,
 *   configuration: { action: "log", limit: 50 },
 * });
 * ```
 *
 * **Example:** Block third-party applications above 20 requests a second
 * ```typescript
 * yield* Auth0.RateLimitPolicy("ThirdParty", {
 *   consumerSelector: "third_party_clients",
 *   configuration: { action: "block", limit: 20 },
 * });
 * ```
 *
 * @resource
 * @product Security
 */
export const RateLimitPolicy = Resource<RateLimitPolicy>("Auth0.RateLimitPolicy");

type ObservedPolicy =
  | policies.RateLimitPolicy
  | policies.GetRateLimitPolicyResponseContent
  | policies.CreateRateLimitPolicyResponseContent
  | policies.UpdateRateLimitPolicyResponseContent;

const PAGE_SIZE = 50;
const DEFAULT_RESOURCE = "oauth_authentication_api";
const DEFAULT_CONSUMER = "client";
const CLIENT_SELECTOR = "client_id:";

const wireConfiguration = (
  configuration: RateLimitPolicyConfiguration,
): policies.RateLimitPolicyConfiguration =>
  configuration.action === "redirect"
    ? {
        action: "redirect",
        limit: configuration.limit,
        redirect_uri: configuration.redirectUri,
      }
    : configuration.action === "allow"
      ? { action: "allow" }
      : { action: configuration.action, limit: configuration.limit };

const fromWire = (
  configuration: policies.RateLimitPolicyConfiguration,
): RateLimitPolicyConfiguration =>
  configuration.action === "redirect"
    ? {
        action: "redirect",
        limit: (configuration as policies.RateLimitPolicyConfigurationCase2).limit,
        redirectUri: (configuration as policies.RateLimitPolicyConfigurationCase2).redirect_uri,
      }
    : configuration.action === "allow"
      ? { action: "allow" }
      : {
          action: configuration.action as "block" | "log",
          limit: (configuration as policies.RateLimitPolicyConfigurationCase1).limit,
        };

const sameConfiguration = (a: RateLimitPolicyConfiguration, b: RateLimitPolicyConfiguration) =>
  JSON.stringify(wireConfiguration(a)) === JSON.stringify(wireConfiguration(b));

const toAttrs = (policy: ObservedPolicy): RateLimitPolicyAttributes => ({
  policyId: policy.id,
  resource: policy.resource,
  consumer: policy.consumer,
  consumerSelector: policy.consumer_selector,
  configuration: fromWire(policy.configuration),
});

/** Get a policy by its ID; `undefined` when missing. */
const getPolicy = (policyId: string) =>
  policies
    .getRateLimitPolicy({ id: policyId })
    .pipe(Effect.catchTag("RateLimitPolicyNotFound", () => Effect.undefined));

const listPolicies = (filter: Omit<policies.GetRateLimitPoliciesRequest, "take" | "from">) =>
  policies.getRateLimitPolicies.items({ ...filter, take: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((items) => Array.from(items) as policies.RateLimitPolicy[]),
  );

/** The identity a policy is found by: its resource, consumer and selector (unique in the tenant). */
const identityOf = (props: RateLimitPolicyProps) => ({
  resource: props.resource ?? DEFAULT_RESOURCE,
  consumer: props.consumer ?? DEFAULT_CONSUMER,
  consumer_selector: props.consumerSelector,
});

const findByIdentity = Effect.fn(function* (identity: ReturnType<typeof identityOf>) {
  const found = yield* listPolicies(identity);
  return found.find(
    (policy) =>
      policy.resource === identity.resource &&
      policy.consumer === identity.consumer &&
      policy.consumer_selector === identity.consumer_selector,
  );
});

/** By the ID in state, else by the identity this resource claims. */
const observe = Effect.fn(function* (
  policyId: string | undefined,
  identity: ReturnType<typeof identityOf>,
) {
  if (policyId !== undefined) {
    const byId = yield* getPolicy(policyId);
    if (byId !== undefined) return { policy: byId as ObservedPolicy, byId: true };
  }
  const byIdentity = yield* findByIdentity(identity);
  return byIdentity === undefined
    ? undefined
    : { policy: byIdentity as ObservedPolicy, byId: false };
});

export const RateLimitPolicyProvider = () =>
  Provider.succeed(RateLimitPolicy, {
    stables: ["policyId", "resource", "consumer", "consumerSelector"],
    // A policy can target an application: delete the policy first.
    nuke: { dependsOn: ["Auth0.Client"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // The resource, consumer and selector identify the policy. An
      // application keeps its ID across updates, so an unresolved selector
      // targets a new application.
      if (
        !isResolved(news.consumerSelector) ||
        !isResolved(news.resource) ||
        !isResolved(news.consumer) ||
        news.consumerSelector !== olds.consumerSelector ||
        (news.resource ?? DEFAULT_RESOURCE) !== (olds.resource ?? DEFAULT_RESOURCE) ||
        (news.consumer ?? DEFAULT_CONSUMER) !== (olds.consumer ?? DEFAULT_CONSUMER)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output, previous }) {
      const identity =
        output !== undefined
          ? {
              resource: output.resource,
              consumer: output.consumer,
              consumer_selector: output.consumerSelector,
            }
          : olds !== undefined
            ? identityOf(olds)
            : undefined;
      if (identity === undefined) return undefined;
      const found = yield* observe(output?.policyId, identity);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.policy);
      // No name or metadata to mark ownership: only the ID in state (or the
      // previous generation's) proves the policy is ours.
      const owned = found.byId || (previous !== undefined && previous.policyId === found.policy.id);
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const listed = yield* listPolicies({});
      const targeted = listed.filter((policy) =>
        policy.consumer_selector.startsWith(CLIENT_SELECTOR),
      );
      if (targeted.length === 0) return [];
      // Only policies that target an application Alchemy created.
      const clients = yield* auth0.getClients
        .items({ per_page: 100, fields: "client_id,client_metadata", include_fields: true })
        .pipe(
          Stream.runCollect,
          Effect.map((items) => Array.from(items) as auth0.Client[]),
        );
      const owned = new Set(
        clients
          .filter(
            (client) => client.client_id !== undefined && isAlchemyManaged(client.client_metadata),
          )
          .map((client) => client.client_id!),
      );
      return targeted
        .filter((policy) => owned.has(policy.consumer_selector.slice(CLIENT_SELECTOR.length)))
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      const identity = identityOf(news);

      // Observe: by the ID in state, else by the identity.
      let policy: ObservedPolicy | undefined = (yield* observe(output?.policyId, identity))?.policy;

      // Ensure. The identity is unique in the tenant: a concurrent create
      // answers 409 (`RateLimitPolicyAlreadyExists`), observe the winner.
      if (policy === undefined) {
        policy = yield* policies
          .createRateLimitPolicy({
            ...identity,
            configuration: wireConfiguration(news.configuration),
          })
          .pipe(
            Effect.map((created) => created as ObservedPolicy),
            Effect.catchTag("RateLimitPolicyAlreadyExists", (conflict) =>
              findByIdentity(identity).pipe(
                Effect.flatMap((found) =>
                  found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
                ),
              ),
            ),
          );
      }

      // Sync the configuration against what Auth0 holds.
      if (!sameConfiguration(fromWire(policy.configuration), news.configuration)) {
        policy = yield* policies.updateRateLimitPolicy({
          id: policy.id,
          configuration: wireConfiguration(
            news.configuration,
          ) as policies.PatchRateLimitPolicyConfigurationRequestContent,
        });
      }
      return toAttrs(policy);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 404 for a policy that is already gone.
      yield* policies
        .deleteRateLimitPolicy({ id: output.policyId })
        .pipe(Effect.catchTag("RateLimitPolicyNotFound", () => Effect.void));
    }),
  });

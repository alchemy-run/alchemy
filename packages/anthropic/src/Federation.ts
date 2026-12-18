import type * as Output from "alchemy/Output";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

/** The audience a host's identity tokens are issued for, unless you name another. */
export const FEDERATION_AUDIENCE = "https://api.anthropic.com";

export interface FederatedIdentityConfig {
  /**
   * The federation rule the host's identity tokens are checked against: a
   * {@link FederationRule}'s `federationRuleId`, or the id (`fdrl_…`) of one
   * that exists.
   */
  readonly rule: string | Output.Output<string>;
  /** The organization's UUID, from the Console's organization settings. */
  readonly organizationId: string | Output.Output<string>;
  /**
   * The workspace the host acts in (`wrkspc_…`). Required when the rule
   * covers more than one workspace.
   */
  readonly workspace?: string | Output.Output<string>;
  /**
   * The `aud` of the host's identity tokens. The rule's `match.audience`
   * must be the same value.
   * @default "https://api.anthropic.com"
   */
  readonly audience?: string;
}

/** How a host's bindings sign in without a stored key. Provided by {@link federated}. */
export class FederatedIdentity extends Context.Service<
  FederatedIdentity,
  FederatedIdentityConfig
>()("Anthropic.FederatedIdentity") {}

/**
 * Give a host's Anthropic bindings no key. The host exchanges a token its
 * own platform signs for a short-lived Claude token, through a federation
 * rule you declare: workload identity federation.
 *
 * Without this Layer, a binding gives its host the deploying stack's API
 * key as a secret. With it, a host whose platform issues identity tokens (a
 * Cloudflare Worker) holds no Anthropic credential at all: at deploy the
 * host is told to issue tokens for one audience, and at run time each
 * binding exchanges one for a token that lives minutes and can do only what
 * the rule's service account can.
 *
 * You declare the trust: a {@link FederationIssuer} for the platform's
 * issuer, a {@link ServiceAccount} with the workspace role the host needs,
 * and a {@link FederationRule} that matches this one host. Match the
 * token's subject, never the issuer alone.
 *
 * A host whose platform issues no tokens (a Worker under `alchemy dev`)
 * keeps the stack's key, as without this Layer. The bindings that use the
 * Admin API key (`ReadOrganization`, `ReadUsage`, `ReadAnalytics`,
 * `ReadPlugins`, `UpdateApiKey`, `CreateWorkspace`) always do: a service
 * account is not an organization admin.
 *
 * Declaring an issuer, a service account and a rule takes an OAuth access
 * token with the `org:admin` scope (`authToken` in the Anthropic profile).
 *
 * ### A Worker with no Anthropic key
 * **Example:** Provide the Layer beside the bindings
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const createMessage = yield* Anthropic.CreateMessage();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const message = yield* createMessage({
 *           model: "claude-haiku-5-5",
 *           max_tokens: 64,
 *           messages: [{ role: "user", content: "Say hi" }],
 *         });
 *         return yield* HttpServerResponse.json(message.content);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(
 *       Layer.mergeAll(
 *         Anthropic.CreateMessageHttp,
 *         Anthropic.federated({
 *           rule: "fdrl_01WCz1FkmYMm4gnmykNKUu3Q",
 *           organizationId: "1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9",
 *         }),
 *       ),
 *     ),
 *   ),
 * ) {}
 * ```
 *
 * ### Trusting one Worker
 * **Example:** An issuer, a service account and a rule for one Worker
 * ```typescript
 * const issuer = yield* Anthropic.FederationIssuer("Cloudflare", {
 *   issuerUrl: "https://oidc.cloudflare.com/accounts/0123456789abcdef0123456789abcdef",
 * });
 * const account = yield* Anthropic.ServiceAccount("ApiWorker", {});
 * yield* Anthropic.ServiceAccountWorkspaceMember("ApiWorkerInProduction", {
 *   workspace: "wrkspc_01JwQvzr7rXLA5AGx3HKfFUJ",
 *   serviceAccount: account.serviceAccountId,
 *   role: "workspace_developer",
 * });
 * const rule = yield* Anthropic.FederationRule("ApiWorker", {
 *   issuer: issuer.federationIssuerId,
 *   serviceAccount: account.serviceAccountId,
 *   match: {
 *     audience: "https://api.anthropic.com",
 *     // A Worker's tokens name it by its immutable id.
 *     claims: { sub: "worker:9a7806061c88ada191ed06f989cc3dac" },
 *   },
 *   oauthScope: "workspace:developer",
 *   workspaces: ["wrkspc_01JwQvzr7rXLA5AGx3HKfFUJ"],
 * });
 * ```
 *
 * @layer
 * @product Workload Identity
 * @provides Anthropic.FederatedIdentity
 */
export const federated = (config: FederatedIdentityConfig): Layer.Layer<FederatedIdentity> =>
  Layer.succeed(FederatedIdentity, config);

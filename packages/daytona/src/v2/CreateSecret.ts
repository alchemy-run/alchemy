import type * as secrets from "@distilled.cloud/daytona/v2/secrets";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { NameOutsidePrefix } from "./CreateVolume.ts";
import type { SecretAttributes } from "./Secret.ts";

export interface SetSecretInput {
  /** Project-unique secret name. */
  readonly name: string;
  /** Secret value (write-only). */
  readonly value: string | Redacted.Redacted<string>;
  /** Required egress domain allowlist (e.g. `["api.openai.com"]` or `["*"]`). */
  readonly allowedDomains: string[];
  /** Optional description. */
  readonly description?: string;
}

export interface CreateSecretClient {
  /** Create or update a project secret. */
  set(
    input: SetSecretInput,
  ): Effect.Effect<
    SecretAttributes,
    secrets.SetSecretError | secrets.UpdateSecretError | secrets.GetSecretError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Fetch secret metadata by name, or `undefined`. */
  get(
    name: string,
  ): Effect.Effect<SecretAttributes | undefined, secrets.GetSecretError, RuntimeContext>;
  /**
   * List secrets in the project (within `prefix`, when set). Backed by search,
   * so a secret set a moment ago can take a few seconds to appear.
   */
  list(): Effect.Effect<SecretAttributes[], secrets.SearchSecretsError, RuntimeContext>;
  /** Search secrets with filters. */
  search(
    input?: secrets.SearchSecretsRequest,
  ): Effect.Effect<
    secrets.SecretSearchPage,
    secrets.SearchSecretsError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Delete a secret by name. Deleting a missing secret succeeds. */
  delete(
    name: string,
  ): Effect.Effect<void, secrets.DeleteSecretError | NameOutsidePrefix, RuntimeContext>;
}

export interface CreateSecretOptions {
  /** Every secret name the binding creates must start with this prefix. */
  readonly prefix?: string;
}

/**
 * Create, update, search, and delete Daytona v2 project secrets at runtime
 * from any host (e.g. per-tenant API keys injected only to allowed hosts).
 *
 * Mints a project-wide {@link ProjectApiKey} with `read:secrets`,
 * `write:secrets`, and `delete:secrets`. Daytona v2 signs no workload identity
 * a host could federate with, so the host gets its own key, kept `Redacted`
 * in its environment. Secrets set at runtime are not deleted when the stack
 * is destroyed; delete them with `delete(name)`.
 *
 * ### Binding to a Host
 * **Example:** A Worker that stores a tenant's GitHub token
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: Daytona names secrets like environment variables, [A-Za-z_][A-Za-z0-9_]*
 *     const secrets = yield* DaytonaV2.CreateSecret({ prefix: "TENANT_" });
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const request = yield* HttpServerRequest;
 *         const body = yield* request.json;
 *         const { tenantId, token } = yield* Schema.decodeUnknownEffect(
 *           Schema.Struct({ tenantId: Schema.String, token: Schema.String }),
 *         )(body);
 *         const stored = yield* secrets.set({
 *           name: `TENANT_${tenantId}_GH`,
 *           value: Redacted.make(token),
 *           allowedDomains: ["api.github.com"],
 *         });
 *         return yield* HttpServerResponse.json({ name: stored.name });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(DaytonaV2.CreateSecretHttp)),
 * ) {}
 * ```
 *
 * ### Per-Tenant Secret Injection
 * The sandbox sees a placeholder in the variable; Daytona substitutes the
 * value only in requests to the secret's `allowedDomains`.
 *
 * **Example:** Attach the tenant's secret to the sandbox you create for them
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * // init
 * const secrets = yield* DaytonaV2.CreateSecret({ prefix: "TENANT_" });
 * const sandboxes = yield* DaytonaV2.CreateSandbox(Base);
 * // runtime: the variable name must be the secret's name
 * const tenantId = "acme";
 * const ghToken = Redacted.make("ghp_...");
 * const name = `TENANT_${tenantId}_GH`;
 * yield* secrets.set({ name, value: ghToken, allowedDomains: ["api.github.com"] });
 * const sandbox = yield* sandboxes.create({ secrets: { [name]: name } });
 * ```
 *
 * ### Rotating and Removing
 * **Example:** Rotate a value, then delete it when the tenant leaves
 * ```typescript
 * // init
 * const secrets = yield* DaytonaV2.CreateSecret({ prefix: "TENANT_" });
 * // runtime: `set` updates an existing secret in place
 * const name = "TENANT_acme_GH";
 * const newToken = Redacted.make("ghp_...");
 * yield* secrets.set({ name, value: newToken, allowedDomains: ["api.github.com"] });
 * yield* secrets.delete(name);
 * ```
 *
 * @binding
 * @product Secret
 */
export interface CreateSecret extends Binding.Service<
  CreateSecret,
  "DaytonaV2.CreateSecret",
  (options?: CreateSecretOptions) => Effect.Effect<CreateSecretClient>
> {}

export const CreateSecret = Binding.Service<CreateSecret>("DaytonaV2.CreateSecret");

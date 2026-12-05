import type * as secrets from "@distilled.cloud/daytona-v2/secrets";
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
  /** List secrets in the project. */
  list(): Effect.Effect<
    SecretAttributes[],
    secrets.ListSecretsError | secrets.SearchSecretsError,
    RuntimeContext
  >;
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
 * Mints a least-privilege {@link ProjectApiKey} with `read:secrets`,
 * `write:secrets`, and `delete:secrets`.
 *
 * ### Per-Tenant Secret Injection
 * **Example:** Store a tenant's token scoped to `api.github.com`
 * ```typescript
 * // Daytona names secrets like environment variables: [A-Za-z_][A-Za-z0-9_]*
 * const secrets = yield* DaytonaV2.CreateSecret({ prefix: "TENANT_" });
 * yield* secrets.set({
 *   name: `TENANT_${tenantId}_GH`,
 *   value: ghToken,
 *   allowedDomains: ["api.github.com"],
 * });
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

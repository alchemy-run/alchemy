import type * as workers from "@distilled.cloud/cloudflare/workers";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/** A Worker script on the account, as the Workers API lists it. */
export interface WorkerScriptInfo {
  /** The script's name. */
  name: string;
  /** The script's compatibility date. */
  compatibilityDate: string | undefined;
  /** When the script was first uploaded, as an ISO 8601 timestamp. */
  createdOn: string;
  /** When the script last changed, as an ISO 8601 timestamp. */
  modifiedOn: string;
}

/** Options shared by the account-level Workers Scripts bindings. */
export interface ScriptsTokenOptions {
  /**
   * A Secrets Store secret holding an API token with the binding's
   * permission group on the account. Bind one made outside the stack with
   * `Cloudflare.SecretsStore.Secret.lookup`: its value never leaves
   * Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * which needs a deploy credential that can create API tokens, and keeps
   * the token's value in the stack's state.
   */
  token?: Secret;
}

/** The account-level script reads `Workers Scripts Read` allows. */
export interface ReadScriptsClient {
  /** Read a script by name; `undefined` when the account has none with that name. */
  getScript(
    name: string,
  ): Effect.Effect<
    WorkerScriptInfo | undefined,
    workers.ListScriptsError | SecretError,
    RuntimeContext
  >;
  /** List the account's scripts. */
  listScripts(): Effect.Effect<
    WorkerScriptInfo[],
    workers.ListScriptsError | SecretError,
    RuntimeContext
  >;
}

/**
 * Read the account's Worker scripts (names, compatibility dates, upload
 * times) at runtime. Grants the `Workers Scripts Read` permission group on
 * the account and nothing more.
 *
 * ### List the account's Workers
 * **Example:** Find the Workers a platform deployed for its tenants
 * ```typescript
 * Effect.gen(function* () {
 *   const scripts = yield* Cloudflare.Workers.ReadScripts();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const all = yield* scripts.listScripts();
 *       return yield* HttpServerResponse.json(all.filter((s) => s.name.startsWith("tenant-")));
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Workers.ReadScriptsHttp));
 * ```
 *
 * @binding
 * @product Workers
 * @category Workers & Compute
 */
export interface ReadScripts extends Binding.Service<
  ReadScripts,
  "Cloudflare.Workers.ReadScripts",
  (options?: ScriptsTokenOptions) => Effect.Effect<ReadScriptsClient>
> {}

export const ReadScripts = Binding.Service<ReadScripts>("Cloudflare.Workers.ReadScripts");

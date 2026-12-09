import type * as workers from "@distilled.cloud/cloudflare/workers";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { ReadScriptsClient, ScriptsTokenOptions, WorkerScriptInfo } from "./ReadScripts.ts";

/** A Worker to upload with {@link WriteScriptsClient.putScript}. */
export interface PutWorkerScriptOptions {
  /** The script's ES modules, by file name. */
  modules: Record<string, string>;
  /** The module that exports the Worker's handlers. */
  mainModule: string;
  /** The Workers runtime version the script targets, e.g. `"2025-01-01"`. */
  compatibilityDate: string;
  /** Runtime features to turn on, e.g. `["nodejs_compat"]`. */
  compatibilityFlags?: string[];
}

/**
 * The account-level script operations `Workers Scripts Write` allows, with
 * {@link ReadScriptsClient}'s reads.
 */
export interface WriteScriptsClient extends ReadScriptsClient {
  /**
   * Upload a Worker, or replace one with the same name. A script that throws
   * at startup fails with `ScriptStartupError`.
   */
  putScript(
    name: string,
    script: PutWorkerScriptOptions,
  ): Effect.Effect<
    WorkerScriptInfo,
    workers.PutScriptError | workers.ListScriptsError | SecretError,
    RuntimeContext
  >;
  /** Delete a Worker. Deleting a missing Worker succeeds. */
  deleteScript(
    name: string,
  ): Effect.Effect<void, workers.DeleteScriptError | SecretError, RuntimeContext>;
}

/**
 * Upload, replace and delete the account's Worker scripts at runtime, for
 * example a Worker per customer built by a platform. Grants the
 * `Workers Scripts Write` permission group on the account and nothing more.
 *
 * Cloudflare scopes the group to the whole account, so the token can change
 * any Worker on it, including the one calling it. To only list Workers, use
 * `ReadScripts`.
 *
 * ### Deploy a Worker at runtime
 * **Example:** Upload a tenant's Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const scripts = yield* Cloudflare.Workers.WriteScripts();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const script = yield* scripts.putScript("tenant-acme", {
 *         mainModule: "index.js",
 *         modules: {
 *           "index.js": `export default { fetch: () => new Response("hello acme") }`,
 *         },
 *         compatibilityDate: "2025-01-01",
 *       });
 *       return HttpServerResponse.text(script.name);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Workers.WriteScriptsHttp));
 * ```
 *
 * @binding
 * @product Workers
 * @category Workers & Compute
 */
export interface WriteScripts extends Binding.Service<
  WriteScripts,
  "Cloudflare.Workers.WriteScripts",
  (options?: ScriptsTokenOptions) => Effect.Effect<WriteScriptsClient>
> {}

export const WriteScripts = Binding.Service<WriteScripts>("Cloudflare.Workers.WriteScripts");

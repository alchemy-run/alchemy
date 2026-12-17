import type * as wfp from "@distilled.cloud/cloudflare/workers-for-platforms";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import type { WorkerUploadMetadata } from "../Workers/Worker.ts";

/** A script in a dispatch namespace, as Cloudflare lists it. */
export interface ScriptInfo {
  /** The script's name. */
  name: string;
  /** Hash of the script's modules, unquoted. `undefined` when Cloudflare sent none. */
  etag: string | undefined;
  /** When the script was created, as an ISO 8601 timestamp. */
  createdOn: string;
  /** When the script was last modified, as an ISO 8601 timestamp. */
  modifiedOn: string;
  /** The script's tags. */
  tags: string[];
}

/** One module of a script: its file name, upload content type and bytes. */
export interface ScriptModule {
  name: string;
  /** The content type the module uploads under, such as `application/javascript+module`. */
  type: string;
  bytes: ArrayBuffer;
}

/** A script's code, as {@link WriteScriptsClient.getScriptContent} downloads it. */
export interface ScriptContent {
  /** Hash of the modules, unquoted: it equals the {@link ScriptInfo.etag} of a script put with them. */
  etag: string;
  /** The name of the module that exports the handlers. */
  mainModule: string;
  modules: ScriptModule[];
}

/** What a script uploads with: Cloudflare's metadata part, and the modules it names. */
export interface ScriptUpload {
  /** Bindings, compatibility date, tags, migrations and the rest of Cloudflare's upload metadata. */
  metadata: WorkerUploadMetadata;
  modules: ScriptModule[];
  /** The module in `modules` that exports the handlers. Overrides `metadata.mainModule`. */
  mainModule: string;
}

/** A script's settings, as Cloudflare answers them. */
export type ScriptSettings = wfp.GetDispatchNamespaceScriptSettingsResponse;

/** A secret bound to a script. Its value is never read back. */
export interface ScriptSecret {
  name: string;
  type: string;
}

/**
 * A script's content came back in a form {@link WriteScriptsClient.getScriptContent}
 * can't read as modules: Cloudflare sends `application/javascript` for a
 * service-worker script, the body didn't parse as `multipart/form-data`, or
 * it named no entrypoint.
 */
export class ScriptContentError extends Data.TaggedError("ScriptContentError")<{
  namespace: string;
  scriptName: string;
  contentType: string;
  message: string;
}> {}

/** Options for {@link WriteScripts}. */
export interface ScriptsTokenOptions {
  /**
   * A Secrets Store secret holding an API token granted
   * `Workers Scripts Write` on the account, or Cloudflare's narrower
   * "Workers Namespace Editor" role on one dispatch namespace. Bind one made
   * outside the stack with `Cloudflare.SecretsStore.Secret.lookup`: its value
   * never leaves Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * which needs a deploy credential that can create API tokens, and keeps
   * the token's value in the stack's state.
   */
  token?: Secret;
}

type Without<E, Tag extends string> = Exclude<E, { _tag: Tag }>;

/** The script operations of a dispatch namespace that `Workers Scripts Write` allows. */
export interface WriteScriptsClient {
  /**
   * Upload a script, or replace the one under that name. Its tags are
   * `metadata.tags`.
   *
   * A script whose top-level code fails fails with `ScriptStartupError`.
   * One that runs over Cloudflare's startup CPU limit fails with
   * `ScriptStartupCpuLimitExceeded`; Cloudflare's CPU reading varies between
   * uploads of the same script, so a script near the limit can pass on a retry.
   */
  putScript(
    namespace: string,
    name: string,
    script: ScriptUpload,
  ): Effect.Effect<
    ScriptInfo,
    wfp.UpdateDispatchNamespaceScriptError | SecretError,
    RuntimeContext
  >;
  /** Read a script; `undefined` when the namespace has none with that name. */
  getScript(
    namespace: string,
    name: string,
  ): Effect.Effect<
    ScriptInfo | undefined,
    Without<wfp.GetDispatchNamespaceScriptError, "DispatchNamespaceScriptNotFound"> | SecretError,
    RuntimeContext
  >;
  /**
   * List a namespace's scripts, every page. `tags` is Cloudflare's filter, a
   * comma-separated list of `<tag>:yes` (has the tag) and `<tag>:no`.
   */
  listScripts(
    namespace: string,
    options?: { tags?: string },
  ): Effect.Effect<
    ScriptInfo[],
    wfp.ListDispatchNamespaceScriptsError | SecretError,
    RuntimeContext
  >;
  /**
   * Delete a script. Cloudflare refuses while another Worker references it
   * unless `force` is set. Deleting a missing script succeeds.
   */
  deleteScript(
    namespace: string,
    name: string,
    options?: { force?: boolean },
  ): Effect.Effect<
    void,
    | Without<wfp.DeleteDispatchNamespaceScriptError, "DispatchNamespaceScriptNotFound">
    | SecretError,
    RuntimeContext
  >;
  /**
   * Download a script's modules; `undefined` when the namespace has no such
   * script. Each module's `type` is derived from its name, as an upload sets it.
   * Only a module Worker has modules to give: a service-worker script, a body
   * that doesn't parse, or one without an entrypoint fails `ScriptContentError`.
   */
  getScriptContent(
    namespace: string,
    name: string,
  ): Effect.Effect<
    ScriptContent | undefined,
    | Without<wfp.GetDispatchNamespaceScriptContentError, "DispatchNamespaceScriptNotFound">
    | ScriptContentError
    | SecretError,
    RuntimeContext
  >;
  /** Read a script's settings (bindings, compatibility date, ...); `undefined` when it is missing. */
  getScriptSettings(
    namespace: string,
    name: string,
  ): Effect.Effect<
    ScriptSettings | undefined,
    | Without<wfp.GetDispatchNamespaceScriptSettingsError, "DispatchNamespaceScriptNotFound">
    | SecretError,
    RuntimeContext
  >;
  /** List the secrets bound to a script, by name. Values are never returned. */
  listScriptSecrets(
    namespace: string,
    name: string,
  ): Effect.Effect<
    ScriptSecret[],
    wfp.ListDispatchNamespaceScriptSecretsError | SecretError,
    RuntimeContext
  >;
  /** Bind a secret text to a script, replacing one of that name. */
  putScriptSecret(
    namespace: string,
    name: string,
    secret: { name: string; text: Redacted.Redacted<string> },
  ): Effect.Effect<
    void,
    wfp.UpdateDispatchNamespaceScriptSecretError | SecretError,
    RuntimeContext
  >;
  /** Remove a secret from a script. A missing secret, or script, succeeds. */
  deleteScriptSecret(
    namespace: string,
    name: string,
    secretName: string,
  ): Effect.Effect<
    void,
    | Without<
        Without<wfp.DeleteDispatchNamespaceScriptSecretError, "DispatchNamespaceScriptNotFound">,
        "SecretNotFound"
      >
    | SecretError,
    RuntimeContext
  >;
  /** List a script's tags. */
  listScriptTags(
    namespace: string,
    name: string,
  ): Effect.Effect<
    string[],
    wfp.ListDispatchNamespaceScriptTagsError | SecretError,
    RuntimeContext
  >;
  /**
   * Replace a script's whole tag list with `tags`, as Cloudflare does: tags
   * the list leaves out are removed. Answers the script's tags afterwards.
   */
  putScriptTags(
    namespace: string,
    name: string,
    tags: string[],
  ): Effect.Effect<
    string[],
    wfp.UpdateDispatchNamespaceScriptTagError | SecretError,
    RuntimeContext
  >;
  /** Remove a tag from a script. A missing tag succeeds. */
  deleteScriptTag(
    namespace: string,
    name: string,
    tag: string,
  ): Effect.Effect<void, wfp.DeleteDispatchNamespaceScriptTagError | SecretError, RuntimeContext>;
}

/**
 * Upload, read and delete the scripts of the account's dispatch namespaces at
 * runtime. Grants the `Workers Scripts Write` permission group on the account
 * and nothing more.
 *
 * Cloudflare scopes that group to the whole account, so the token can change
 * any Worker on it, in or outside a dispatch namespace, the platform's own
 * included.
 *
 * Every call takes the namespace, because the token is account-wide:
 * Cloudflare's narrower "Workers Namespace Editor" role reaches one dispatch
 * namespace, but an `alchemy login` (OAuth) session can't mint it, so the
 * binding mints the account-wide group. A caller holding its own
 * namespace-scoped token passes it through `token`.
 *
 * There is no read-only twin: "Workers Scripts Read" downloads script code, so
 * it would read every script on the account.
 *
 * ### Upload and list scripts
 * **Example:** Put a script into a namespace and list it
 * ```typescript
 * Effect.gen(function* () {
 *   const scripts = yield* Cloudflare.WorkersForPlatforms.WriteScripts();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       yield* scripts.putScript("customers", "acme", {
 *         metadata: { compatibilityDate: "2026-01-01", tags: ["plan-pro"] },
 *         mainModule: "worker.js",
 *         modules: [
 *           {
 *             name: "worker.js",
 *             type: "application/javascript+module",
 *             bytes: new TextEncoder().encode("export default { fetch: () => new Response('hi') }").buffer,
 *           },
 *         ],
 *       });
 *       const pro = yield* scripts.listScripts("customers", { tags: "plan-pro:yes" });
 *       return HttpServerResponse.json(pro.map((script) => script.name));
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.WorkersForPlatforms.WriteScriptsHttp));
 * ```
 *
 * ### Read a script's code and settings
 * **Example:** Download the modules of a script
 * ```typescript
 * const content = yield* scripts.getScriptContent("customers", "acme");
 * const settings = yield* scripts.getScriptSettings("customers", "acme");
 * ```
 *
 * ### Manage secrets and tags
 * **Example:** Bind a secret and replace a script's tags
 * ```typescript
 * yield* scripts.putScriptSecret("customers", "acme", { name: "API_KEY", text: Redacted.make("s3cret") });
 * yield* scripts.putScriptTags("customers", "acme", ["plan-pro", "eu"]);
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "SCRIPTS_TOKEN" });
 * const scripts = yield* Cloudflare.WorkersForPlatforms.WriteScripts({ token });
 * ```
 *
 * @binding
 * @product Workers for Platforms
 * @category Workers & Compute
 */
export interface WriteScripts extends Binding.Service<
  WriteScripts,
  "Cloudflare.WorkersForPlatforms.WriteScripts",
  (options?: ScriptsTokenOptions) => Effect.Effect<WriteScriptsClient>
> {}

export const WriteScripts = Binding.Service<WriteScripts>(
  "Cloudflare.WorkersForPlatforms.WriteScripts",
);

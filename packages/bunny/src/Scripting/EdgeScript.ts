import * as scripting from "@distilled.cloud/bunny/scripting";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { InputProps } from "alchemy/Input";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding, type ResourceClass } from "alchemy/Resource";
import { splitEnvStrings } from "alchemy/RuntimeContext";
import { sha256 } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";
import { valueHash } from "./internal.ts";
import { bundleAsyncScript } from "./ScriptBundle.ts";

export type { InferEnv } from "./InferEnv.ts";
export { ScriptBundleNotSingleFile, ScriptTooLarge } from "./ScriptBundle.ts";

/** bunny.net answered an Edge Script without the members every script has. */
export class EdgeScriptUnexpectedResponse extends Data.TaggedError("EdgeScriptUnexpectedResponse")<{
  readonly message: string;
}> {}

/** A published release did not become the script's live release in time. */
export class EdgeScriptReleaseNotLive extends Data.TaggedError("EdgeScriptReleaseNotLive")<{
  readonly scriptId: number;
}> {
  override get message() {
    return `The release published for Edge Script ${this.scriptId} is not its live release yet.`;
  }
}

/** A middleware script was declared with a linked pull zone, which bunny.net refuses. */
export class EdgeScriptMiddlewareLinkedPullZone extends Data.TaggedError(
  "EdgeScriptMiddlewareLinkedPullZone",
)<{
  readonly name: string;
}> {
  override get message() {
    return `Edge Script "${this.name}" is a middleware: it can't have a linked pull zone. Remove \`linkedPullZone\` and attach the script to a pull zone instead.`;
  }
}

/**
 * How a script takes part in a request: `standalone` answers it (it is the
 * origin of its pull zone), `middleware` changes requests and responses on
 * their way through a pull zone that has another origin.
 */
export type EdgeScriptType = "standalone" | "middleware";

export interface EdgeScriptProps<Env extends Record<string, any> = Record<string, any>> {
  /**
   * Name of the script, shown in the dashboard. If omitted, a unique name is
   * generated. Script names are not unique on bunny.net. Changing it renames
   * the script in place; the hostname of its linked pull zone stays.
   */
  name?: string;
  /**
   * `standalone` answers requests itself; `middleware` runs inside a pull
   * zone's request flow.
   *
   * Changing it replaces the script: bunny.net ignores a new type on update.
   * @default "standalone"
   */
  scriptType?: EdgeScriptType;
  /**
   * Whether bunny.net creates a pull zone for the script and serves it on a
   * `*.bunny.run` hostname. Turn it off for a standalone script you serve
   * from a pull zone of your own. A middleware script never has one.
   *
   * Changing it replaces the script.
   * @default true for a standalone script, false for a middleware
   */
  linkedPullZone?: boolean;
  /**
   * Path of the handler file, relative to where the deploy runs. Alchemy
   * bundles it as written into one ESM file (imports from `node:*`,
   * `bunny.net:*`, `@bunny.net/edgescript-sdk`, URLs, `npm:` and `jsr:` stay
   * imports) and publishes it as a release whenever the bundle changes.
   */
  main: string;
  /**
   * Environment of the script. A plain value becomes an edge script variable
   * and a `Redacted` value an edge script secret; anything that isn't a
   * string is stored as JSON. Values may be literals, `Config` values and
   * other resources' outputs. Variables and secrets of the script that are
   * not declared here are deleted. A change applies in place and publishes a
   * release, which is what makes the running script pick it up at once
   * (without one, bunny.net takes up to a minute).
   *
   * `Bunny.Scripting.InferEnv` types a handler's environment from these keys.
   */
  env?: Env;
}

export interface EdgeScriptAttributes {
  /** Numeric id of the script. */
  scriptId: number;
  /** Name of the script. */
  name: string;
  /** Whether the script is standalone or a middleware. */
  scriptType: EdgeScriptType;
  /**
   * Public `https://….bunny.run` address of the script's linked pull zone.
   * `undefined` for a script without one.
   */
  url: string | undefined;
  /** Numeric id of the linked pull zone, deleted with the script. */
  pullZoneId: number | undefined;
  /** Name of the linked pull zone. */
  pullZoneName: string | undefined;
  /**
   * Key that lets its holder deploy code to this script, as the bunny.net
   * GitHub action does.
   */
  deploymentKey: Redacted.Redacted<string>;
  /** Id of the live release. `undefined` until the first one is published. */
  releaseId: number | undefined;
  /** SHA-256 of the script's code. */
  codeHash: string;
  /**
   * SHA-256 of each secret's value by name. bunny.net never returns a
   * secret, so a changed value is detected by comparing these.
   */
  secretHashes: Record<string, string>;
}

/**
 * What a binding attaches to a script: environment entries, merged under the
 * script's own `env`. A `Redacted` value becomes a secret.
 */
export interface EdgeScriptBinding {
  env?: Record<string, unknown>;
}

/**
 * Props for {@link EdgeScript.lookup}: find a script this stack doesn't
 * manage by its id, or by its name (the first match: names are not unique).
 */
export type EdgeScriptLookup = { scriptId: number } | { name: string };

export type EdgeScript<Env extends Record<string, any> = Record<string, any>> = Resource<
  "Bunny.Scripting.EdgeScript",
  EdgeScriptProps<Env>,
  EdgeScriptAttributes,
  EdgeScriptBinding,
  Providers,
  EdgeScriptLookup
>;

/**
 * A bunny.net Edge Script: JavaScript or TypeScript that runs on bunny.net's
 * edge, on a Deno-based runtime. A standalone script answers requests itself
 * from a `*.bunny.run` hostname (bunny.net creates a pull zone for it, and
 * deletes it with the script); a middleware script changes requests and
 * responses inside a pull zone.
 *
 * Each deploy bundles `main`, uploads the code when it differs from what the
 * script has, publishes a release when the code or the environment changed,
 * and returns once that release is the live one. bunny.net's edge serves it
 * a few seconds later.
 * A script runs at most 30 seconds of CPU per request in 128 MB, starts in
 * 500 ms, and holds up to 128 variables of 2 KB each in 10 MB of code.
 *
 * bunny.net has no tags or labels. Alchemy recognises a script as its own by
 * the generated name; a script found under a `name` you chose, with no prior
 * state, is treated as someone else's until you deploy with `--adopt`.
 * @see https://bunny.net/docs/scripting
 *
 * ### Async scripts
 * Declare the script with `main` pointing at a handler file. Alchemy bundles
 * that file as written, with no Effect runtime in it. The handler is the
 * file's default export: a `fetch` that gets the request and the script's
 * environment.
 *
 * **Example:** Declaring a script in your stack
 * ```typescript
 * export const Api = Bunny.Scripting.EdgeScript("Api", {
 *   main: "./src/api.ts",
 *   env: { GREETING: "hello" },
 * });
 *
 * export type ApiEnv = Bunny.Scripting.InferEnv<typeof Api>;
 * ```
 *
 * **Example:** Writing the handler
 * ```typescript
 * // src/api.ts
 * import type { ApiEnv } from "../alchemy.run.ts";
 *
 * export default {
 *   async fetch(request: Request, env: ApiEnv) {
 *     return new Response(`${env.GREETING} from ${new URL(request.url).pathname}`);
 *   },
 * };
 * ```
 *
 * **Example:** Using the address of the deployed script
 * ```typescript
 * const api = yield* Bunny.Scripting.EdgeScript("Api", { main: "./src/api.ts" });
 * return { url: api.url };
 * ```
 *
 * **Example:** A handler written with the bunny.net SDK
 * ```typescript
 * // src/api.ts: a file that registers itself needs no default export
 * import * as BunnySDK from "@bunny.net/edgescript-sdk";
 * import process from "node:process";
 *
 * BunnySDK.net.http.serve(
 *   async (request: Request) => new Response(`${process.env.GREETING} ${request.method}`),
 * );
 * ```
 *
 * ### Environment variables and secrets
 * A plain `env` value is stored as an edge script variable, readable in the
 * dashboard. A `Redacted` value is stored as an edge script secret, which
 * bunny.net never shows again. The handler reads both the same way: from its
 * `env` argument, `process.env` or `Deno.env.get`.
 *
 * **Example:** Literals, a secret from the environment, and another resource's output
 * ```typescript
 * const assets = yield* Bunny.Storage.StorageZone("Assets", {});
 *
 * const api = yield* Bunny.Scripting.EdgeScript("Api", {
 *   main: "./src/api.ts",
 *   env: {
 *     GREETING: "hello",
 *     API_KEY: Config.redacted("API_KEY"),
 *     STORAGE_ZONE: assets.name,
 *     STORAGE_PASSWORD: assets.password,
 *   },
 * });
 * ```
 *
 * ### Middleware scripts
 * A middleware script exports the hooks it implements. bunny.net refuses a
 * linked pull zone for one: attach it to a pull zone, which runs it between
 * the client, the cache and the origin.
 *
 * **Example:** Declaring a middleware
 * ```typescript
 * const headers = yield* Bunny.Scripting.EdgeScript("Headers", {
 *   scriptType: "middleware",
 *   main: "./src/headers.ts",
 * });
 * ```
 *
 * **Example:** Writing the middleware
 * ```typescript
 * // src/headers.ts
 * export default {
 *   async onOriginResponse({ response }: { request: Request; response: Response }) {
 *     response.headers.set("x-served-by", "alchemy");
 *     return response;
 *   },
 * };
 * ```
 *
 * ### Looking up an existing script
 * `EdgeScript.lookup` references a script Alchemy doesn't manage. It is read
 * during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Add a variable to a script created in the dashboard
 * ```typescript
 * const legacy = Bunny.Scripting.EdgeScript.lookup({ scriptId: 12345 });
 *
 * yield* Bunny.Scripting.Variable("LegacyGreeting", {
 *   scriptId: legacy.scriptId,
 *   name: "GREETING",
 *   value: "hello",
 * });
 * ```
 *
 * @resource
 * @product Edge Scripting
 */
export const EdgeScript = Resource<EdgeScript>("Bunny.Scripting.EdgeScript") as {
  /**
   * Async form: captures the `env` literal so {@link InferEnv} can type the
   * handler's environment.
   */
  <const Env extends Record<string, any>>(
    id: string,
    props: InputProps<EdgeScriptProps<Env>>,
  ): Effect.Effect<EdgeScript<Env>, never, Providers>;
} & ResourceClass<EdgeScript>;

// EXTENSION POINT (Effect form): the class form, `EdgeScript<Self>()(id,
// { main: import.meta.url }, Effect.gen(...))`, replaces the `Resource(...)`
// call above with core's `Platform("Bunny.Scripting.EdgeScript", …)`. The
// binding contract ({@link EdgeScriptBinding}) and the provider below already
// take bound `env`; the Effect bundle is a second entry in `ScriptBundle.ts`.

const scriptName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : // bunny.net names the linked pull zone `<name>-<5 characters>`, and a
      // pull zone name holds at most 60.
      createPhysicalName({ id, lowercase: true, maxLength: 48 });

const typeOf = (script: scripting.EdgeScriptModel): EdgeScriptType =>
  script.ScriptType === 2 ? "middleware" : "standalone";

const typeCode = (scriptType: EdgeScriptType) => (scriptType === "middleware" ? 2 : 1);

const wantsPullZone = (props: { scriptType?: EdgeScriptType; linkedPullZone?: boolean }) =>
  props.linkedPullZone ?? (props.scriptType ?? "standalone") === "standalone";

/** Environment bound to the script, then its own `env` on top. */
const desiredEnv = (
  bindings: ReadonlyArray<ResourceBinding<EdgeScriptBinding> & { action?: string }>,
  env: Record<string, unknown> | undefined,
) => {
  const bound = bindings
    .filter((binding) => binding.action !== "delete")
    .reduce<Record<string, unknown>>((all, binding) => ({ ...all, ...binding.data.env }), {});
  return splitEnvStrings({ ...bound, ...env });
};

export const EdgeScriptProvider = () =>
  Provider.effect(
    EdgeScript,
    Effect.gen(function* () {
      const add = yield* scripting.addEdgeScript;
      const get = yield* scripting.getEdgeScript;
      const update = yield* scripting.updateEdgeScript;
      const del = yield* scripting.deleteEdgeScript;
      const list = yield* scripting.listEdgeScripts;
      const getCode = yield* scripting.getEdgeScriptCode;
      const setCode = yield* scripting.setEdgeScriptCode;
      const publish = yield* scripting.publishEdgeScriptRelease;
      const getActiveRelease = yield* scripting.getActiveEdgeScriptRelease;
      const upsertVariable = yield* scripting.upsertEdgeScriptVariable;
      const deleteVariable = yield* scripting.deleteEdgeScriptVariable;
      const listSecrets = yield* scripting.listEdgeScriptSecrets;
      const upsertSecret = yield* scripting.upsertEdgeScriptSecret;
      const deleteSecret = yield* scripting.deleteEdgeScriptSecret;

      const toAttrs = Effect.fn(function* (
        script: scripting.EdgeScriptModel,
        known: { codeHash: string; secretHashes: Record<string, string> },
      ) {
        if (script.Id === undefined || !script.Name || !script.DeploymentKey) {
          return yield* new EdgeScriptUnexpectedResponse({
            message: `bunny.net Edge Script "${script.Name ?? script.Id}" is missing its id, name or deployment key`,
          });
        }
        const pullZone = script.LinkedPullZones?.[0];
        const hostname = script.DefaultHostname ?? pullZone?.DefaultHostname ?? undefined;
        return {
          scriptId: script.Id,
          name: script.Name,
          scriptType: typeOf(script),
          url:
            hostname === undefined
              ? undefined
              : hostname.startsWith("http")
                ? hostname
                : `https://${hostname}`,
          pullZoneId: pullZone?.Id,
          pullZoneName: pullZone?.PullZoneName ?? undefined,
          deploymentKey: script.DeploymentKey,
          releaseId:
            script.CurrentReleaseId !== undefined && script.CurrentReleaseId > 0
              ? script.CurrentReleaseId
              : undefined,
          codeHash: known.codeHash,
          secretHashes: known.secretHashes,
        } satisfies EdgeScriptAttributes;
      });

      const getById = (id: number) =>
        get({ id }).pipe(
          Effect.map((script) => (script.Deleted === true ? undefined : script)),
          Effect.catchTag("EdgeScriptNotFound", () => Effect.undefined),
        );

      // The list's `search` matches substrings, so filter to the exact name.
      // Names are not unique on bunny.net: the first match is taken.
      const findByName = (name: string) =>
        list.items({ search: name, includeLinkedPullzones: true }).pipe(
          Stream.filter((script) => script.Name === name && script.Deleted !== true),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      const observe = Effect.fn(function* (scriptId: number | undefined, name: string) {
        if (scriptId !== undefined) {
          const script = yield* getById(scriptId);
          if (script) return script;
        }
        const found = yield* findByName(name);
        // The script itself is the authoritative read (variables, hostname).
        return found?.Id === undefined ? undefined : yield* getById(found.Id);
      });

      const secretsOf = (id: number) =>
        listSecrets({ id }).pipe(Effect.map((response) => response.Secrets ?? []));

      /** Hash of the code the script holds now, for `read`. */
      const observedCodeHash = Effect.fn(function* (id: number) {
        const current = yield* getCode({ id });
        return current.Code ? yield* sha256(current.Code) : "";
      });

      return {
        stables: ["scriptId", "scriptType", "url", "pullZoneId", "pullZoneName", "deploymentKey"],

        list: () =>
          list.items({ includeLinkedPullzones: true }).pipe(
            Stream.filter((script) => script.Deleted !== true && looksAlchemyNamed(script.Name)),
            Stream.mapEffect((script) => toAttrs(script, { codeHash: "", secretHashes: {} })),
            Stream.runCollect,
            Effect.map((scripts) => [...scripts]),
          ),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (
            (news.scriptType ?? "standalone") !== output.scriptType ||
            wantsPullZone(news) !== (output.pullZoneId !== undefined)
          ) {
            return { action: "replace" } as const;
          }
          // The props don't show a change to the handler file: bundle it.
          const bundle = yield* bundleAsyncScript(news.main);
          if (bundle.hash !== output.codeHash) return { action: "update" } as const;
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* scriptName(id, olds?.name));
          const script = yield* observe(output?.scriptId, name);
          if (script?.Id === undefined) return undefined;
          const secrets = yield* secretsOf(script.Id);
          const codeHash = yield* observedCodeHash(script.Id);
          const attrs = yield* toAttrs(script, {
            codeHash,
            // Only the secrets that still exist keep their hash.
            secretHashes: Object.fromEntries(
              Object.entries(output?.secretHashes ?? {}).filter(([key]) =>
                secrets.some((secret) => secret.Name === key),
              ),
            ),
          });
          // bunny.net has no tags: a script found under an explicit,
          // user-chosen name without prior state may belong to someone else.
          const ours = output !== undefined || olds?.name === undefined;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, bindings }) {
          const name = yield* scriptName(id, news.name);
          const scriptType = news.scriptType ?? "standalone";
          if (scriptType === "middleware" && news.linkedPullZone === true) {
            return yield* new EdgeScriptMiddlewareLinkedPullZone({ name });
          }
          const bundle = yield* bundleAsyncScript(news.main);

          // Observe, then ensure. Names are not unique, so a create never
          // collides: there is no already-exists race to catch.
          const observed = yield* observe(output?.scriptId, output?.name ?? name);
          const script =
            observed ??
            (yield* add({
              Name: name,
              ScriptType: typeCode(scriptType),
              CreateLinkedPullZone: wantsPullZone(news),
            }));
          if (script.Id === undefined) {
            return yield* new EdgeScriptUnexpectedResponse({
              message: `bunny.net created Edge Script "${name}" without an id`,
            });
          }
          const scriptId = script.Id;

          // Sync the name.
          if (script.Name !== name) {
            yield* update({ id: scriptId, Name: name });
          }

          // Sync variables against the ones the script has now.
          const env = desiredEnv(bindings, news.env);
          const variables = script.EdgeScriptVariables ?? [];
          let envChanged = false;
          for (const [key, value] of Object.entries(env.plain)) {
            const current = variables.find((variable) => variable.Name === key);
            if (current === undefined || (current.DefaultValue ?? "") !== value) {
              yield* upsertVariable({
                id: scriptId,
                Name: key,
                Required: false,
                DefaultValue: value,
              });
              envChanged = true;
            }
          }
          for (const variable of variables) {
            if (variable.Id !== undefined && !(variable.Name && variable.Name in env.plain)) {
              yield* deleteVariable({ id: scriptId, variableId: variable.Id }).pipe(
                Effect.catchTag("EdgeScriptVariableNotFound", () => Effect.void),
              );
              envChanged = true;
            }
          }

          // Sync secrets. A value can't be read back: one is written when the
          // secret is missing or its hash differs from the last one written.
          const secrets = yield* secretsOf(scriptId);
          const secretHashes: Record<string, string> = {};
          for (const [key, value] of Object.entries(env.secrets)) {
            const hash = yield* valueHash(value);
            const exists = secrets.some((secret) => secret.Name === key);
            if (!exists || output?.secretHashes?.[key] !== hash) {
              yield* upsertSecret({ id: scriptId, Name: key, Secret: value });
              envChanged = true;
            }
            secretHashes[key] = hash;
          }
          for (const secret of secrets) {
            if (secret.Id !== undefined && !(secret.Name && secret.Name in env.secrets)) {
              yield* deleteSecret({ id: scriptId, secretId: secret.Id }).pipe(
                Effect.catchTag("EdgeScriptSecretNotFound", () => Effect.void),
              );
              envChanged = true;
            }
          }

          // Sync the code, then the release. Uploaded code is a draft until
          // it is published, so the live release is compared on its own: a
          // deploy interrupted between the two publishes on the next run.
          // A changed environment is published too: running scripts pick it
          // up with a release, and only within a minute without one.
          const current = yield* getCode({ id: scriptId });
          if (current.Code !== bundle.code) {
            yield* setCode({ id: scriptId, Code: bundle.code });
          }
          const hasRelease = script.CurrentReleaseId !== undefined && script.CurrentReleaseId > 0;
          const active = hasRelease ? yield* getActiveRelease({ id: scriptId }) : undefined;
          if (active?.Code !== bundle.code || envChanged) {
            yield* publish({ id: scriptId });
            const isLive = (release: scripting.EdgeScriptReleaseModel) =>
              release.Id !== active?.Id && release.Code === bundle.code && release.Status === 1;
            const live = yield* getActiveRelease({ id: scriptId }).pipe(
              Effect.repeat({ schedule: Schedule.spaced("1 second"), until: isLive, times: 10 }),
            );
            if (!isLive(live)) {
              return yield* new EdgeScriptReleaseNotLive({ scriptId });
            }
          }

          const final = yield* get({ id: scriptId });
          return yield* toAttrs(final, { codeHash: bundle.hash, secretHashes });
        }),

        // The linked pull zone only serves this script: it goes with it.
        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.scriptId, deleteLinkedPullZones: true }).pipe(
            Effect.catchTag("EdgeScriptNotFound", () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* (props) {
          const script =
            "scriptId" in props
              ? yield* getById(props.scriptId)
              : yield* observe(undefined, props.name);
          if (script?.Id === undefined) return undefined;
          const codeHash = yield* observedCodeHash(script.Id);
          return yield* toAttrs(script, { codeHash, secretHashes: {} });
        }),
      };
    }),
  );

import * as scripting from "@distilled.cloud/bunny/scripting";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { InputProps } from "alchemy/Input";
import { createPhysicalName } from "alchemy/PhysicalName";
import { Platform, type Main, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { LookupMethod, Resource, ResourceBinding } from "alchemy/Resource";
import { splitEnvStrings } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { sha256 } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";
import {
  makeEdgeScriptRuntimeContext,
  type EdgeScriptRuntimeContext,
} from "./EdgeScriptRuntimeContext.ts";
import { valueHash } from "./internal.ts";
import { bundleScript } from "./ScriptBundle.ts";

export type { EdgeScriptRuntimeContext } from "./EdgeScriptRuntimeContext.ts";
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

/**
 * The script's `*.bunny.run` hostname still answers bunny.net's Edge
 * Scripting placeholder: the edge was reached and has no release to serve.
 */
export class EdgeScriptNotServing extends Data.TaggedError("EdgeScriptNotServing")<{
  readonly scriptName: string;
  readonly scriptId: number;
  readonly url: string;
  /** Status of the placeholder's answer. */
  readonly status: number;
}> {
  override get message() {
    return `Edge Script "${this.scriptName}" (${this.scriptId}) is published, but ${this.url} still answers bunny.net's placeholder (${this.status}). The release may only need longer to reach the edge: deploy again.`;
  }
}

/** A middleware script was declared with a linked pull zone, which bunny.net refuses. */
export class EdgeScriptMiddlewareLinkedPullZone extends Data.TaggedError(
  "EdgeScriptMiddlewareLinkedPullZone",
)<{
  readonly scriptName: string;
}> {
  override get message() {
    return `Edge Script "${this.scriptName}" is a middleware: it can't have a linked pull zone. Remove \`linkedPullZone\` and attach the script to a pull zone instead.`;
  }
}

/** An Effect-form script was declared as a middleware. */
export class EdgeScriptEffectMiddleware extends Data.TaggedError("EdgeScriptEffectMiddleware")<{
  readonly scriptName: string;
}> {
  override get message() {
    return `Edge Script "${this.scriptName}" is a middleware written in the Effect form, which serves \`fetch\` only. Write a middleware as an async script: \`main\` pointing at a file whose default export holds the hooks.`;
  }
}

/**
 * How a script takes part in a request: `standalone` answers it (it is the
 * origin of its pull zone), `middleware` changes requests and responses on
 * their way through a pull zone that has another origin.
 */
export type EdgeScriptType = "standalone" | "middleware";

export interface EdgeScriptProps<
  Env extends Record<string, any> = Record<string, any>,
> extends PlatformProps {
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
   * The script's entry. For an async script, the path of the handler file,
   * relative to where the deploy runs; for an Effect script,
   * `import.meta.url` of the file that declares it. Alchemy bundles it into
   * one ESM file (imports from `node:*`, `bunny.net:*`,
   * `@bunny.net/edgescript-sdk`, URLs, `npm:` and `jsr:` stay imports) and
   * publishes it as a release whenever the bundle changes.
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
   * `Bunny.Scripting.InferEnv` types an async handler's environment from
   * these keys. In an Effect script, values read with `Config` and bound by
   * bindings during Construction are added to these.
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

/**
 * Services an Effect script's Construction and handlers get from the host,
 * beyond the ones every platform provides. An Edge Script adds none.
 */
export type EdgeScriptServices = never;

/** What an Effect script's Construction returns: its `fetch` handler. */
export type EdgeScriptShape = Main<EdgeScriptServices>;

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
 * from a `*.bunny.run` hostname; a middleware script changes requests and
 * responses inside a pull zone.
 *
 * Alchemy bundles the script into one file, creates it, keeps its variables
 * and secrets in step with `env`, and publishes a release whenever the code
 * or the environment changed. A script's first deploy returns once its
 * `*.bunny.run` hostname answers with the script instead of bunny.net's
 * placeholder, so the first request you send reaches your handler. To find
 * out, each deploy requests `/__alchemy_ready__` on that hostname for about
 * 20 seconds. A deploy fails with `EdgeScriptNotServing` only when the
 * placeholder is still what answers; when the linked pull zone refuses the
 * deploying machine (token authentication, a blocked country or address) or
 * the hostname can't be reached from it, the deploy logs a warning and
 * succeeds, since the script may well be serving everyone else. A later
 * release takes about two more seconds to replace the previous one at the
 * edge, which keeps answering until then. bunny.net creates the pull zone a
 * standalone script is served from, and Alchemy deletes it with the script. A pull zone you attach a
 * middleware to, and a hostname of your own, are separate resources
 * (`Bunny.CDN.PullZone`, `Bunny.CDN.Hostname`).
 *
 * A script is written in one of two forms. An **async** script is an
 * ordinary handler file, bundled as written. An **Effect** script is a class
 * whose file is both the declaration and the program: Construction reads
 * configuration and binds resources, and the `fetch` it returns runs per
 * request.
 *
 * bunny.net has no tags or labels. Alchemy recognises a script as its own by
 * the generated name; a script found under a `name` you chose, with no prior
 * state, is treated as someone else's until you deploy with `--adopt`.
 *
 * :::caution
 * A script holds at most 10 MB of code and 128 variables of 2 KB each, runs
 * 30 seconds of CPU per request in 128 MB, and must start within 500 ms. An
 * Effect script's bundle carries the Effect runtime (about 0.9 MB for a
 * script with no bindings), and its program is built on the first request
 * an isolate serves rather than at startup. Each value it reads with
 * `Config` during Construction, and each value a binding binds, takes one
 * variable or secret.
 * :::
 *
 * :::caution
 * bunny.net documents no shutdown hook for a script, and no way to keep one
 * running past its response. A finalizer added during an Effect script's
 * Construction never runs. A finalizer added in `fetch` runs once the
 * response has been handed to bunny.net (for a streamed body, once the
 * stream ends): keep it short.
 * :::
 *
 * :::caution
 * A script that fails to start still deploys: an Effect script whose
 * Construction fails answers every request with an empty 500, and a script
 * that throws while it loads an empty 503. The cause is in the script's
 * log: read it in the dashboard or with the `Bunny.Scripting.ListLogs`
 * binding.
 * :::
 *
 * :::caution
 * Changing `scriptType` or `linkedPullZone` replaces the script. A
 * replaced standalone script gets a new `*.bunny.run` hostname.
 * :::
 * @see https://bunny.net/docs/scripting
 * @see https://bunny.net/docs/edge-scripting-limits
 *
 * ### Async scripts
 * Declare the script with `main` pointing at a handler file. Alchemy bundles
 * that file as written, with no Effect runtime in it. The handler is the
 * file's default export: a `fetch` that gets the request and the script's
 * environment.
 *
 * **Example:** Declaring a script in your stack
 * ```typescript
 * // alchemy.run.ts
 * export const Api = Bunny.Scripting.EdgeScript("Api", {
 *   main: "./src/api.ts",
 *   env: { GREETING: "hello" },
 * });
 *
 * // { readonly GREETING: string }
 * export type ApiEnv = Bunny.Scripting.InferEnv<typeof Api>;
 * ```
 *
 * **Example:** Declaring a script whose environment reads another resource
 * ```typescript
 * // alchemy.run.ts
 * export const Assets = Bunny.Storage.StorageZone("Assets", {});
 *
 * // The zone's name exists once the zone is declared, so the script is
 * // declared inside an Effect, after it. Yield `Api` in your stack.
 * export const Api = Effect.gen(function* () {
 *   const assets = yield* Assets;
 *   return yield* Bunny.Scripting.EdgeScript("Api", {
 *     main: "./src/api.ts",
 *     env: { GREETING: "hello", STORAGE_ZONE: assets.name },
 *   });
 * });
 *
 * // { readonly GREETING: string; readonly STORAGE_ZONE: string }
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
 * ### Effect scripts
 * Declare the script as a class with `main: import.meta.url`. The Effect
 * passed last is Construction: it runs at deploy, to record what the script
 * needs, and once per isolate at the edge. The `fetch` it returns handles
 * each request in a `Scope` of its own.
 *
 * **Example:** Declaring and writing the script
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         return HttpServerResponse.text("hello");
 *       }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Deploying it from your stack
 * ```typescript
 * // alchemy.run.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Alchemy from "alchemy";
 * import * as Effect from "effect/Effect";
 * import Api from "./src/api.ts";
 *
 * export default Alchemy.Stack(
 *   "App",
 *   { providers: Bunny.providers(), state: Alchemy.localState() },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     return { url: api.url };
 *   }),
 * );
 * ```
 *
 * **Example:** Reading configuration during Construction
 * ```typescript
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: read from the deploying machine's environment at deploy,
 *     // stored as an edge script secret, and read from it at the edge
 *     const mode = yield* Config.String("APP_MODE");
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         return HttpServerResponse.text(mode);
 *       }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Reading the script's own `env` in a request
 * ```typescript
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   {
 *     main: import.meta.url,
 *     env: { GREETING: "hello", API_KEY: Config.Redacted("API_KEY") },
 *   },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const greeting = yield* Config.String("GREETING");
 *         const apiKey = yield* Config.Redacted("API_KEY");
 *         const authorized = Redacted.value(apiKey).length > 0;
 *         return HttpServerResponse.text(authorized ? greeting : "no key");
 *       }).pipe(Effect.orDie),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Cleaning up after a request
 * ```typescript
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runs once the response has been written
 *         yield* Effect.addFinalizer(() => Effect.log("request done"));
 *         return HttpServerResponse.text("hello");
 *       }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Storage Bindings
 * An Effect script reads and writes an Edge Storage zone through a binding.
 * Binding the zone in Construction stores the zone's name, region and
 * password as variables and a secret of the script (the read-only password
 * for `ReadZone`), and returns a client whose calls run in `fetch`.
 * bunny.net gives a script no identity of its own, so the password is the
 * credential. Provide the binding's `*Http` layer on Construction.
 *
 * **Example:** Listing and downloading files
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Assets = Bunny.Storage.StorageZone("Assets", {});
 *
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: binds the zone's read-only password to the script
 *     const zone = yield* Assets;
 *     const assets = yield* Bunny.Storage.ReadZone(zone);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const file = yield* assets.downloadFile("images/logo.png").pipe(
 *           Effect.catchTag("ObjectNotFound", () => Effect.succeed(undefined)),
 *         );
 *         if (file === undefined) return HttpServerResponse.empty({ status: 404 });
 *         return HttpServerResponse.stream(file.body, { contentType: "image/png" });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.ReadZoneHttp)),
 * ) {}
 * ```
 *
 * **Example:** Uploading and deleting files
 * ```typescript
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const zone = yield* Assets;
 *     const assets = yield* Bunny.Storage.ReadWriteZone(zone);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* assets.uploadFile("notes/hello.txt", "hello");
 *         const files = yield* assets.listFiles("notes/");
 *         yield* assets.deleteFile("notes/hello.txt");
 *         return yield* HttpServerResponse.json(files.map((file) => file.ObjectName));
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.ReadWriteZoneHttp)),
 * ) {}
 * ```
 *
 * ### Database Bindings
 * `Bunny.Database.Connect` gives the script a connection to a Bunny
 * Database. Binding it in Construction creates a token for this script and
 * stores it as a secret, next to the database's URL. The bundle resolves
 * `@libsql/client` to its web build, so `SQL.LibSQL` and `Drizzle.LibSQL`
 * are imported as they are anywhere else.
 *
 * **Example:** Querying with Effect SQL
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as SQL from "@alchemy.run/sql/SQLite";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Db = Bunny.Database.Database("Db", { migrations: "./migrations" });
 *
 * // The script is served through a pull zone: nothing it answers is cached.
 * const headers = { "cache-control": "no-store" };
 *
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: creates a token for this script and binds it as a secret
 *     const db = yield* Db;
 *     const conn = yield* Bunny.Database.Connect(db);
 *     const sql = yield* SQL.LibSQL(conn);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         yield* sql`INSERT INTO notes (body) VALUES (${"hello"})`;
 *         const rows = yield* sql<{ n: number }>`SELECT count(*) AS n FROM notes`;
 *         return yield* HttpServerResponse.json({ count: rows[0]?.n }, { headers });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Database.ConnectHttp)),
 * ) {}
 * ```
 *
 * **Example:** Querying with Drizzle
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Drizzle from "@alchemy.run/drizzle/LibSQL";
 * import { eq } from "drizzle-orm";
 * import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Db = Bunny.Database.Database("Db", { migrations: "./migrations" });
 *
 * const notes = sqliteTable("notes", {
 *   id: integer("id").primaryKey(),
 *   body: text("body").notNull(),
 * });
 *
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const db = yield* Db;
 *     const conn = yield* Bunny.Database.Connect(db);
 *     const drizzle = yield* Drizzle.LibSQL(conn);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* drizzle.insert(notes).values({ body: "hello" });
 *         const rows = yield* drizzle.select().from(notes).where(eq(notes.body, "hello"));
 *         return yield* HttpServerResponse.json(rows.map((row) => row.body));
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Database.ConnectHttp)),
 * ) {}
 * ```
 *
 * ### Stream Bindings
 * `Bunny.Stream.ReadLibrary` lists and reads the videos and collections of
 * a Stream video library. Binding it stores the library's read-only API key
 * as a secret of the script.
 *
 * **Example:** Listing a library's videos
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Stream from "effect/Stream";
 *
 * export const Videos = Bunny.Stream.VideoLibrary("Videos", {});
 *
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: binds the library's read-only key to the script
 *     const library = yield* Videos;
 *     const videos = yield* Bunny.Stream.ReadLibrary(library);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const all = yield* Stream.runCollect(videos.listVideos({ orderBy: "date" }));
 *         return yield* HttpServerResponse.json(
 *           [...all].map((video) => ({ guid: video.guid, title: video.title })),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.ReadLibraryHttp)),
 * ) {}
 * ```
 *
 * ### Edge Scripting Bindings
 * `Bunny.Scripting.GetStatistics` and `Bunny.Scripting.ListLogs` read the
 * statistics and logs of another script. The host gets a scoped API key
 * that may read those of the bound script and nothing else. Bind another
 * script, not the host itself.
 *
 * **Example:** Reading another script's statistics and logs
 * ```typescript
 * // src/dashboard.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Layer from "effect/Layer";
 *
 * export const Api = Bunny.Scripting.EdgeScript("Api", { main: "./src/api.ts" });
 *
 * export default class Dashboard extends Bunny.Scripting.EdgeScript<Dashboard>()(
 *   "Dashboard",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: a scoped key for the statistics and logs of `Api`
 *     const api = yield* Api;
 *     const getStatistics = yield* Bunny.Scripting.GetStatistics(api);
 *     const listLogs = yield* Bunny.Scripting.ListLogs(api);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const statistics = yield* getStatistics({ hourly: true });
 *         const page = yield* listLogs({ order: "desc", logsToReturn: 50 });
 *         return yield* HttpServerResponse.json({
 *           statistics,
 *           // `log` is the runtime's JSON line; `message` is what was logged.
 *           messages: (page.logs ?? []).map((entry) => JSON.parse(entry.log ?? "{}").message),
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(
 *       Layer.mergeAll(Bunny.Scripting.GetStatisticsHttp, Bunny.Scripting.ListLogsHttp),
 *     ),
 *   ),
 * ) {}
 * ```
 *
 * ### CDN Bindings
 * `Bunny.CDN.PurgeUrl` and `Bunny.CDN.PurgeCache` purge a pull zone's
 * cache, with a scoped API key that holds `PullZone.Purge` on that zone
 * only. The bindings work on any host. Alchemy's tests run them on a
 * Cloudflare Worker, which is the host shown here.
 *
 * **Example:** Uploading a file and purging its URL
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Layer from "effect/Layer";
 *
 * export const Files = Bunny.Storage.StorageZone("Files", {});
 *
 * export const Cdn = Effect.gen(function* () {
 *   const files = yield* Files;
 *   return yield* Bunny.CDN.PullZone("Cdn", { storageZoneId: files.storageZoneId });
 * });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
 *   Effect.gen(function* () {
 *     // init: the zone's password, and a key that may purge this pull zone
 *     const zone = yield* Files;
 *     const cdn = yield* Cdn;
 *     const files = yield* Bunny.Storage.WriteZone(zone);
 *     const purgeUrl = yield* Bunny.CDN.PurgeUrl(cdn);
 *     const cdnUrl = yield* cdn.url;
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const path = new URL(request.url, "http://worker").pathname.slice(1);
 *         const base = yield* cdnUrl;
 *         const url = `${base}/${path}`;
 *         const body = yield* request.text;
 *         yield* files.uploadFile(path, body);
 *         yield* purgeUrl({ url });
 *         return yield* HttpServerResponse.json({ url }, { status: 201 });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Layer.mergeAll(Bunny.Storage.WriteZoneHttp, Bunny.CDN.PurgeUrlHttp))),
 * ) {}
 * ```
 *
 * ### DNS Bindings
 * `Bunny.DNS.ReadZone`, `WriteZone` and `ReadWriteZone` read and change the
 * records of one DNS zone, with a scoped API key limited to that zone. The
 * bindings work on any host. Alchemy's tests run them on a Cloudflare
 * Worker, which is the host shown here.
 *
 * **Example:** Adding and listing records
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Zone = Bunny.DNS.Zone("Zone", { domain: "example.com" });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
 *   Effect.gen(function* () {
 *     // init: a scoped key for this one zone
 *     const zone = yield* Zone;
 *     const dns = yield* Bunny.DNS.ReadWriteZone(zone);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const added = yield* dns.addRecord({
 *           type: "TXT",
 *           name: "hello",
 *           value: "first",
 *           ttl: 60,
 *         });
 *         const listed = yield* dns.listRecords({ type: "TXT", search: "hello" });
 *         yield* dns.deleteRecord(added.recordId);
 *         return yield* HttpServerResponse.json(listed);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.DNS.ReadWriteZoneHttp)),
 * ) {}
 * ```
 *
 * ### Logging Bindings
 * `Bunny.Logging.ReadLogs` reads a pull zone's access log and
 * `Bunny.Logging.ReadOriginErrors` its origin error log, with a scoped API
 * key limited to that zone. The bindings work on any host. Alchemy's tests
 * run them on a Cloudflare Worker, which is the host shown here.
 *
 * **Example:** Reading a pull zone's latest 5xx responses and a day's origin errors
 * ```typescript
 * // src/monitor.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Layer from "effect/Layer";
 *
 * export const Site = Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *
 * export default class Monitor extends Cloudflare.Worker<Monitor>()(
 *   "Monitor",
 *   { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
 *   Effect.gen(function* () {
 *     // init: a scoped key for the logs of this one pull zone
 *     const site = yield* Site;
 *     const logs = yield* Bunny.Logging.ReadLogs(site);
 *     const readOriginErrors = yield* Bunny.Logging.ReadOriginErrors(site);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const page = yield* logs.listLogs({ status: "5xx", limit: 50 });
 *         const day = yield* readOriginErrors({ dateTime: "12-19-2026" });
 *         return yield* HttpServerResponse.json({
 *           failed: (page.data ?? []).map((entry) => entry.path),
 *           originErrors: (day.logs ?? []).map((entry) => entry.labels),
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(Layer.mergeAll(Bunny.Logging.ReadLogsHttp, Bunny.Logging.ReadOriginErrorsHttp)),
 *   ),
 * ) {}
 * ```
 *
 * ### Configuration
 * A plain `env` value is stored as an edge script variable, readable in the
 * dashboard. A `Redacted` value is stored as an edge script secret, which
 * bunny.net never shows again. A script reads both the same way: from an
 * async handler's `env` argument, `process.env` or `Deno.env.get`, or with
 * `Config` in an Effect script. Changing `env` or the code updates the
 * script in place and keeps its hostname.
 *
 * **Example:** Literals, a secret from the environment, and another resource's output
 * ```typescript
 * const assets = yield* Bunny.Storage.StorageZone("Assets", {});
 *
 * const api = yield* Bunny.Scripting.EdgeScript("Api", {
 *   main: "./src/api.ts",
 *   env: {
 *     GREETING: "hello",
 *     MAX_ITEMS: 3,
 *     API_KEY: Config.Redacted("API_KEY"),
 *     STORAGE_ZONE: assets.name,
 *     STORAGE_PASSWORD: assets.password,
 *   },
 * });
 * ```
 *
 * **Example:** A name of your own
 * ```typescript
 * // Renaming later keeps the script and its hostname.
 * const api = yield* Bunny.Scripting.EdgeScript("Api", {
 *   name: "storefront-api",
 *   main: "./src/api.ts",
 * });
 * ```
 *
 * **Example:** A standalone script without a `*.bunny.run` hostname
 * ```typescript
 * // bunny.net creates no pull zone: `url` and `pullZoneId` are undefined.
 * const api = yield* Bunny.Scripting.EdgeScript("Api", {
 *   main: "./src/api.ts",
 *   linkedPullZone: false,
 * });
 * ```
 *
 * ### Packaging
 * A script is one ESM file. Alchemy bundles `main` and everything it
 * imports into it, except what the Edge Scripting runtime resolves itself:
 * `node:*`, `bunny.net:*`, `@bunny.net/edgescript-sdk`, and URL, `npm:` and
 * `jsr:` specifiers stay imports. A bundle over 10 MB fails the deploy with
 * `ScriptTooLarge`.
 *
 * A package with several builds resolves to its web one (the `edge-light`,
 * `worker` and `browser` export conditions, then `default`), so
 * `@libsql/client` and the `SQL.LibSQL` and `Drizzle.LibSQL` clients built
 * on it talk HTTP and WebSocket instead of loading a native library. The
 * runtime refuses fifteen of Node's built-ins, among them `child_process`,
 * `worker_threads`, `vm` and `tty`: an import of one is bundled as a stub
 * that fails when it is called, not when the script loads.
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
 * ### Middleware scripts
 * A middleware script exports the hooks it implements, as an async script
 * (the Effect form serves `fetch` only). bunny.net refuses a linked pull
 * zone for one: attach it to a pull zone, which runs it between the client,
 * the cache and the origin.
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
 * **Example:** Running it on a pull zone
 * ```typescript
 * const headers = yield* Bunny.Scripting.EdgeScript("Headers", {
 *   scriptType: "middleware",
 *   main: "./src/headers.ts",
 * });
 *
 * const site = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 *   middlewareScriptId: headers.scriptId,
 * });
 * ```
 *
 * ### Existing scripts
 * `EdgeScript.lookup` references a script Alchemy doesn't manage, by id or
 * by name. It is read during plan and deploy, never created, updated or
 * deleted. To manage a script that already exists, declare it under its
 * name and adopt it: Alchemy then syncs its code and environment to the
 * props, and deletes it with the stack.
 *
 * **Example:** Add a variable to a script created in the dashboard
 * ```typescript
 * const legacy = Bunny.Scripting.EdgeScript.lookup({ name: "legacy-api" });
 *
 * yield* Bunny.Scripting.Variable("LegacyGreeting", {
 *   scriptId: legacy.scriptId,
 *   name: "GREETING",
 *   value: "hello",
 * });
 * ```
 *
 * **Example:** Take over a script created in the dashboard
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * const api = yield* Bunny.Scripting.EdgeScript("Api", {
 *   name: "legacy-api",
 *   main: "./src/api.ts",
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product Edge Scripting
 */
export const EdgeScript: {
  /**
   * Async form: captures the `env` literal so {@link InferEnv} can type the
   * handler's environment.
   */
  <const Env extends Record<string, any>>(
    id: string,
    props: InputProps<EdgeScriptProps<Env>>,
  ): Effect.Effect<EdgeScript<Env>, never, Providers>;
} & Platform<EdgeScript, EdgeScriptServices, EdgeScriptShape, EdgeScriptRuntimeContext> &
  LookupMethod<EdgeScript> = Platform("Bunny.Scripting.EdgeScript", {
  createRuntimeContext: makeEdgeScriptRuntimeContext("Bunny.Scripting.EdgeScript"),
});

/** The path the readiness probe asks for: the placeholder echoes it. */
const READY_PATH = "/__alchemy_ready__";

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
      const stack = yield* Stack;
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
      const http = yield* HttpClient.HttpClient;

      /**
       * Whether the script's hostname answers with a published release.
       *
       * bunny.net reports a release live the moment it is published, and
       * carries no release id on a response, so the only signal is a
       * request (probed 2026-12-19). For 1.4 to 4.7 seconds after a
       * script's first release the hostname still answers what it did
       * before one existed: the pull zone's own 403 or 500 page while the
       * zone is new, then the Edge Scripting placeholder, `200 Hello from
       * <path>`. Every answer of the scripting service, the placeholder
       * included, carries `cdn-bess-version`; any other body or status
       * with it is the script's own, whatever its handler does (a script
       * that fails to start answers 503 there, and is served all the same).
       * An answer without the header is the pull zone's own: a new zone's
       * page, or a zone that refuses the deploying machine (token
       * authentication, a blocked country or address), which says nothing
       * about the release.
       *
       * This is a raw request rather than a distilled call because its
       * target is the user's own deployed endpoint, not bunny.net's API.
       */
      const probe = (url: string) =>
        http.get(`${url}${READY_PATH}`).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (body) => {
              const scripting = response.headers["cdn-bess-version"] !== undefined;
              const placeholder =
                scripting && response.status === 200 && body === `Hello from ${READY_PATH}`;
              return { status: response.status, served: scripting && !placeholder, placeholder };
            }),
          ),
          Effect.timeout("5 seconds"),
          // A hostname that doesn't resolve or answer yet is not serving.
          Effect.orElseSucceed(() => ({ status: 0, served: false, placeholder: false })),
        );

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
          const bundle = yield* bundleScript(news, stack);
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
            return yield* new EdgeScriptMiddlewareLinkedPullZone({ scriptName: name });
          }
          if (scriptType === "middleware" && news.isExternal !== true) {
            return yield* new EdgeScriptEffectMiddleware({ scriptName: name });
          }
          const bundle = yield* bundleScript(news, stack);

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
          const attrs = yield* toAttrs(final, { codeHash: bundle.hash, secretHashes });

          // Wait until the edge serves a release. A middleware, and a script
          // without a linked pull zone, have no address to ask: for those
          // the live release above is all bunny.net reports. Ten probes
          // two seconds apart, four times the longest wait measured (up to
          // 70 seconds when every probe runs into its 5 second timeout).
          // Only the placeholder fails the deploy: it is the edge saying it
          // has no release. A pull zone that refuses the deploying machine,
          // or a hostname this machine can't reach, hides the answer from
          // here while the script serves everyone else, so that is a
          // warning, like `Bunny.Website.AssetDeployment`'s waits.
          if (attrs.url !== undefined) {
            const last = yield* probe(attrs.url).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("2 seconds"),
                until: (answer) => answer.served,
                times: 10,
              }),
            );
            if (!last.served && !last.placeholder) {
              yield* Effect.logWarning(
                `Edge Script "${name}" is published, but ${attrs.url} ${
                  last.status === 0
                    ? "did not answer this machine"
                    : `answered ${last.status} from its pull zone, not from the script`
                }: could not confirm the edge serves the release.`,
              );
            }
            if (last.placeholder) {
              return yield* new EdgeScriptNotServing({
                scriptName: name,
                scriptId,
                url: attrs.url,
                status: last.status,
              });
            }
          }
          return attrs;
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

import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { currentTenant, ProtectedAuth0Object } from "./internal/Tenant.ts";
import {
  desiredMetadata,
  hasOwnMarkers,
  isAlchemyManaged,
  metadataPatch,
  userMetadata,
} from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface CimdClientProps {
  /**
   * HTTPS URL of the application's Client ID Metadata Document: a JSON
   * document whose `client_id` is this URL, with the application's name,
   * redirect URIs, grant types and keys. It identifies the application, so
   * changing it replaces it.
   */
  metadataUrl: string;
  /**
   * Any value you change when the document changes. Auth0 reads the
   * document when the application is registered or updated, so a new
   * `revision` makes the next deploy register it again and pick up the
   * changes. It is not sent to Auth0.
   */
  revision?: string;
}

export interface CimdClientAttributes {
  /** The Auth0 client ID of the application. */
  clientId: string;
  /** URL of the Client ID Metadata Document (the application's `external_client_id`). */
  metadataUrl: string;
  /** Name of the application, from the document. */
  name: string | undefined;
  /** Type of the application, from the document. */
  appType: string | undefined;
  /** Redirect URIs, from the document. */
  callbacks: string[];
  /** Grant types, from the document. */
  grantTypes: string[];
  /** How the application authenticates at the token endpoint, from the document. */
  tokenEndpointAuthMethod: string | undefined;
  /** Whether Auth0 can currently fetch the document (`available` or `unavailable`). */
  metadataStatus: string | undefined;
}

export type CimdClient = Resource<
  "Auth0.CimdClient",
  CimdClientProps,
  CimdClientAttributes,
  never,
  Providers
>;

/**
 * An application registered from a Client ID Metadata Document (CIMD): the
 * application publishes a JSON document at an HTTPS URL, and Auth0 builds
 * the application (name, redirect URIs, grant types, keys) from it. The
 * URL is the application's identity (`external_client_id`).
 *
 * Auth0 reads the document when the application is registered and each
 * time the resource updates; change `revision` to make a deploy read a
 * changed document again. A new URL replaces the application. Auth0 must
 * be able to fetch the document when the stack deploys: a host deployed in
 * the same stack gets about 30 seconds to start serving it, after which the
 * deploy fails with `ClientMetadataUnavailable`. Users log in with the URL
 * as `client_id` only when the tenant allows it ({@link Tenant}'s
 * `clientIdMetadataDocumentSupported`).
 *
 * Alchemy marks the application with its `client_metadata` markers, so
 * `alchemy nuke` lists only the CIMD applications it registered.
 *
 * @see https://auth0.com/docs/get-started/applications/client-id-metadata-document
 *
 * ### Registering an application from its metadata document
 * **Example:** An MCP client published at a URL
 * ```typescript
 * const agent = yield* Auth0.CimdClient("Agent", {
 *   metadataUrl: "https://agent.example.com/oauth/client.json",
 * });
 * // agent.clientId is the Auth0 client ID; agent.name comes from the document.
 * ```
 *
 * **Example:** A document served by a Cloudflare Worker in the same stack
 * ```typescript
 * // src/document.ts: the document's client_id is its own URL
 * export default class Document extends Cloudflare.Worker<Document>()(
 *   "Document",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const self = yield* Cloudflare.Worker.URL;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const base = yield* self;
 *         return yield* HttpServerResponse.json({
 *           client_id: `${base}/oauth/client.json`,
 *           client_name: "My Agent",
 *           redirect_uris: [`${base}/callback`],
 *           grant_types: ["authorization_code"],
 *           response_types: ["code"],
 *           token_endpoint_auth_method: "none",
 *         });
 *       }),
 *     };
 *   }),
 * ) {}
 *
 * // alchemy.run.ts
 * const document = yield* Document;
 * const agent = yield* Auth0.CimdClient("Agent", {
 *   metadataUrl: Output.interpolate`${document.url}/oauth/client.json`,
 * });
 * ```
 *
 * ### Picking up a changed document
 * **Example:** Register the document again after editing it
 * ```typescript
 * const agent = yield* Auth0.CimdClient("Agent", {
 *   metadataUrl: "https://agent.example.com/oauth/client.json",
 *   revision: "2", // was "1": the next deploy reads the document again
 * });
 * ```
 *
 * @resource
 * @product Applications
 */
export const CimdClient = Resource<CimdClient>("Auth0.CimdClient");

type ObservedClient = auth0.GetClientResponseContent | auth0.Client;

const PAGE_SIZE = 100;

const toAttrs = (client: ObservedClient, metadataUrl: string): CimdClientAttributes => ({
  clientId: client.client_id!,
  metadataUrl: client.external_client_id ?? metadataUrl,
  name: client.name,
  appType: client.app_type,
  callbacks: [...(client.callbacks ?? [])],
  grantTypes: [...(client.grant_types ?? [])],
  tokenEndpointAuthMethod: client.token_endpoint_auth_method ?? undefined,
  metadataStatus: client.external_metadata_status,
});

const getById = (clientId: string) =>
  auth0.getClient({ id: clientId }).pipe(
    Effect.map((client) => client as ObservedClient),
    Effect.catchTag("ClientNotFound", () => Effect.undefined),
  );

/** The application registered from this document; `undefined` when there is none. */
const getByUrl = (metadataUrl: string) =>
  auth0.getClients.items({ per_page: PAGE_SIZE, external_client_id: metadataUrl }).pipe(
    Stream.runCollect,
    Effect.map((clients) =>
      (Array.from(clients) as auth0.Client[]).find(
        (client) => client.client_id !== undefined && client.external_client_id === metadataUrl,
      ),
    ),
  );

/** By the client ID in state, else by the document URL. */
const observe = Effect.fn(function* (clientId: string | undefined, metadataUrl: string) {
  if (clientId !== undefined) {
    const byId = yield* getById(clientId);
    if (byId !== undefined && byId.external_client_id === metadataUrl) return byId;
  }
  return (yield* getByUrl(metadataUrl)) as ObservedClient | undefined;
});

/** The application the deploy authenticates as is never Alchemy's. */
const refuseOwnClient = Effect.fn(function* (clientId: string) {
  const tenant = yield* currentTenant;
  if (tenant.clientId !== undefined && clientId === tenant.clientId) {
    return yield* new ProtectedAuth0Object({
      message: `Refusing to change Auth0 client ${clientId}: it is the application this deploy authenticates as.`,
    });
  }
});

export const CimdClientProvider = () =>
  Provider.succeed(CimdClient, {
    stables: ["clientId", "metadataUrl"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // The URL is the application's identity. One unknown at plan time (a
      // Lambda's function URL while its code changes) is usually the same,
      // and registering it returns the same application: a replacement would
      // then delete it. Reconcile removes the old one if the URL did change,
      // so neither identifier is stable until then.
      if (!isResolved(news.metadataUrl)) return { action: "update", stables: [] } as const;
      if (news.metadataUrl !== olds.metadataUrl) return { action: "replace" } as const;
      // A new `revision` updates in place: reconcile registers the document again.
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const metadataUrl = output?.metadataUrl ?? olds?.metadataUrl;
      // Props of an interrupted create can hold holes where unresolved
      // references were stripped: only a string URL is an identity.
      if (typeof metadataUrl !== "string") return undefined;
      const client = yield* observe(output?.clientId, metadataUrl);
      if (client === undefined) return undefined;
      const attrs = toAttrs(client, metadataUrl);
      if (output !== undefined && output.clientId === client.client_id) return attrs;
      return (yield* hasOwnMarkers(id, client.client_metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const tenant = yield* currentTenant;
      const clients = yield* auth0.getClients
        .items({ per_page: PAGE_SIZE })
        .pipe(Stream.runCollect);
      return (Array.from(clients) as auth0.Client[])
        .filter(
          (client) =>
            client.client_id !== undefined &&
            client.client_id !== tenant.clientId &&
            client.global !== true &&
            client.external_metadata_type === "cimd" &&
            client.external_client_id !== undefined &&
            isAlchemyManaged(client.client_metadata),
        )
        .map((client) => toAttrs(client, client.external_client_id!));
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { metadataUrl } = news;

      // Ensure and sync in one call: registering is an upsert keyed by the
      // URL, and it reads the document again, so a changed document is
      // picked up.
      const registered = yield* auth0
        .createClientsCimdRegister({ external_client_id: metadataUrl })
        .pipe(
          // A host deployed in the same stack (a Worker's new workers.dev
          // URL) takes a few seconds to serve the document Auth0 fetches.
          Effect.retry({
            while: (error) => error._tag === "ClientMetadataUnavailable",
            schedule: Schedule.spaced("3 seconds"),
            times: 10,
          }),
        );
      yield* refuseOwnClient(registered.client_id);

      // Observe what Auth0 holds now, then add Alchemy's markers to the
      // application's metadata (the keys it already holds are kept).
      let client: ObservedClient | undefined = yield* observe(registered.client_id, metadataUrl);
      if (client === undefined) client = yield* auth0.getClient({ id: registered.client_id });
      const desired = yield* desiredMetadata(id, userMetadata(client.client_metadata));
      const patch = metadataPatch(client.client_metadata, desired);
      if (patch !== undefined) {
        client = yield* auth0.updateClient({ id: client.client_id!, client_metadata: patch });
      }

      // The URL turned out to be another one: the application registered from
      // the previous one is a stale generation.
      if (output !== undefined && output.clientId !== client.client_id) {
        const stale = yield* getById(output.clientId);
        if (stale !== undefined && (yield* hasOwnMarkers(id, stale.client_metadata))) {
          yield* auth0.deleteClient({ id: output.clientId });
        }
      }
      return toAttrs(client, metadataUrl);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* refuseOwnClient(output.clientId);
      // Auth0 answers 204 for a client that is already gone.
      yield* auth0.deleteClient({ id: output.clientId });
    }),
  });

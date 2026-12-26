import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** Where the Worker serves its Client ID Metadata Document. */
export const DOCUMENT_PATH = "/oauth/client.json";

/**
 * The application name the next deploy puts in the document. Read when the
 * Worker's props resolve, so a test changes the document between deploys
 * without editing a source file.
 */
let clientName = "Alchemy CIMD Agent";
export const setClientName = (name: string) => {
  clientName = name;
};

/**
 * Serves a Client ID Metadata Document at {@link DOCUMENT_PATH} whose
 * `client_id` is the document's own URL (the Worker's URL plus the path),
 * so Auth0 can register an application from it (`Auth0.CimdClient`). The
 * application's name comes from the `CLIENT_NAME` variable.
 */
export default class CimdDocumentWorker extends Cloudflare.Worker<CimdDocumentWorker>()(
  "CimdDocumentWorker",
  Effect.sync(() => ({ main: import.meta.url, env: { CLIENT_NAME: clientName } })),
  Effect.gen(function* () {
    const self = yield* Cloudflare.Worker.URL;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (request.method !== "GET" || request.url.split("?")[0] !== DOCUMENT_PATH) {
          return yield* HttpServerResponse.json({ error: "Not found" }, { status: 404 });
        }
        const env = yield* Cloudflare.Workers.WorkerEnvironment;
        const base = (yield* self).replace(/\/+$/, "");
        return yield* HttpServerResponse.json({
          client_id: `${base}${DOCUMENT_PATH}`,
          client_name: String(env.CLIENT_NAME),
          client_uri: base,
          redirect_uris: [`${base}/callback`],
          grant_types: ["authorization_code"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        });
      }),
    };
  }),
) {}

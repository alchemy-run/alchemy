// A client of the HTTP API of Alchemy's Cloudflare state store Worker, which the dashboard reaches
// through a service binding. Its requests go to a placeholder origin: a service binding sends each
// request to the bound Worker whatever its host.
//
// The dashboard's own client, not Alchemy's: it parses each answer without its secret values and
// never reads the body of a failed answer. The API is that of `alchemy/State/HttpStateApi`, which
// `StateStore/Api.ts` of `@alchemy.run/cloudflare` serves.
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { AlchemyState, StateStoreError } from "../Services.ts";
import { parseWithoutSecretValues } from "./Sanitize.ts";

/** How the client sends a request: `fetch` of the service binding, or a stand-in in tests. */
type StateStoreFetch = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>;

/**
 * The version of the store's contract that this client reads: the store answers `/version` with one.
 * It is `STATE_STORE_VERSION` of `StateStore/Api.ts` in `@alchemy.run/cloudflare`, which a test
 * compares: that module is the store's Worker and imports Node modules, so this Worker cannot
 * import it.
 */
export const SUPPORTED_VERSION = 10;

/**
 * The oldest version that this client also reads: the read routes and the data are the same from
 * version 9. A dashboard can read a store that an older Alchemy still deploys to.
 */
export const OLDEST_READ_VERSION = 9;

const ORIGIN = "https://state-store.internal";

const isStringList = Schema.is(Schema.Array(Schema.String));
const isVersion = Schema.is(Schema.Struct({ version: Schema.Number }));

/**
 * A name that the URL of a request would read as the segment `.` or `..` and remove: the store would
 * answer for another path.
 */
export const isDotSegment = (name: string) => name === "." || name === "..";

/**
 * The path of a stage of the store. A stack name can hold `/`, such as `acme/platform/api`: the store
 * reads each segment as one encoded path parameter. A resource's fqn is encoded twice, because
 * Alchemy's client encodes it once before its HTTP client encodes the path parameter, and the store
 * decodes it once more after its router did.
 */
const statePath = (
  operation: string,
  stack: string,
  stage?: string,
  fqn?: string,
): Effect.Effect<string, StateStoreError> =>
  [stack, stage, fqn].some((name) => name !== undefined && isDotSegment(name))
    ? Effect.fail(new StateStoreError({ operation, status: null }))
    : Effect.succeed(
        `/state/stacks/${encodeURIComponent(stack)}${
          stage === undefined
            ? ""
            : `/stages/${encodeURIComponent(stage)}${
                fqn === undefined ? "" : `/resources/${encodeURIComponent(encodeURIComponent(fqn))}`
              }`
        }`,
      );

/**
 * The `AlchemyState` of one store. `token` gives the store's bearer token, which every `/state`
 * request sends, also through a service binding; `/version` takes no token. Each value is parsed
 * without its secret values, and an empty answer is `undefined`.
 */
export function stateStoreClient({
  fetch,
  token,
}: {
  fetch: StateStoreFetch;
  token: Effect.Effect<Redacted.Redacted<string>, unknown>;
}) {
  const failed = (operation: string, status: number | null = null) =>
    new StateStoreError({ operation, status });

  /**
   * `token`, read once for each request that the dashboard serves: the store calls of a request
   * find the read by the request in their context. Nothing keeps a token for a later request.
   */
  const tokens = new WeakMap<HttpServerRequest.HttpServerRequest, typeof token>();
  const requestToken = Effect.gen(function* () {
    const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
    if (Option.isNone(request)) {
      return yield* token;
    }
    const once = yield* Effect.cached(token);
    const shared = tokens.get(request.value) ?? once;
    tokens.set(request.value, shared);
    return yield* shared;
  });

  const read = Effect.fn(function* (operation: string, path: string, authorized = true) {
    let request = HttpClientRequest.get(`${ORIGIN}${path}`).pipe(HttpClientRequest.acceptJson);
    if (authorized) {
      const bearer = yield* requestToken.pipe(Effect.mapError(() => failed(operation)));
      request = HttpClientRequest.bearerToken(request, bearer);
    }
    const response = yield* fetch(request).pipe(Effect.mapError(() => failed(operation)));
    // The body of a failed answer is never read: it can hold the store's own error text.
    if (response.status < 200 || response.status > 299) {
      return yield* failed(operation, response.status);
    }
    const text = (yield* response.text.pipe(
      Effect.mapError(() => failed(operation, response.status)),
    )).trim();
    if (text === "") {
      return undefined;
    }
    return yield* Effect.try({
      try: (): unknown => parseWithoutSecretValues(text),
      catch: () => failed(operation),
    });
  });

  const readList = (operation: string, path: string) =>
    read(operation, path).pipe(
      Effect.flatMap((value) =>
        isStringList(value) ? Effect.succeed(value) : Effect.fail(failed(operation)),
      ),
    );

  return AlchemyState.of({
    getVersion: () =>
      read("getVersion", "/version", false).pipe(
        Effect.flatMap((value) =>
          isVersion(value) &&
          value.version >= OLDEST_READ_VERSION &&
          value.version <= SUPPORTED_VERSION
            ? Effect.succeed(value.version)
            : Effect.fail(failed("getVersion")),
        ),
      ),
    listStacks: () => readList("listStacks", "/state/stacks"),
    listStages: (stack) =>
      statePath("listStages", stack).pipe(
        Effect.flatMap((path) => readList("listStages", `${path}/stages`)),
      ),
    list: ({ stack, stage }) =>
      statePath("listResources", stack, stage).pipe(
        Effect.flatMap((path) => readList("listResources", `${path}/resources`)),
      ),
    get: ({ stack, stage, fqn }) =>
      statePath("getState", stack, stage, fqn).pipe(
        Effect.flatMap((path) => read("getState", path)),
      ),
    getOutput: ({ stack, stage }) =>
      statePath("getStackOutput", stack, stage).pipe(
        Effect.flatMap((path) => read("getStackOutput", `${path}/output`)),
      ),
  });
}

// The dashboard API. A stack name can hold `/`, so stacks and stages are query parameters.
import * as Effect from "effect/Effect";
import { Base64Url } from "effect/encoding";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { AlchemyState } from "../Services.ts";
import { assembleStagePayload, rowRecord, stageOutput } from "./Sanitize.ts";
import type { StateRow } from "./Stack/StackDiagram.ts";
import { isDotSegment } from "./StateStore.ts";

/**
 * The rows that one request reads. Cloudflare allows a Worker request 32 calls to service bindings,
 * and a stage request makes at most 3 more: the store's version, its list of rows and its output.
 */
export const MAX_ROWS_PER_REQUEST = 20;

/** The rows of a stage that a request reads at once. */
const ROW_CONCURRENCY = 8;

/** A JSON answer that no cache keeps and no browser reads as another type. */
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  HttpServerResponse.text(JSON.stringify(body), {
    status,
    contentType: "application/json; charset=utf-8",
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers },
  });

/** Whether an `If-None-Match` value names `etag`, by the weak comparison of RFC 9110, 13.1.2. */
const noneMatchHolds = (ifNoneMatch: string, etag: string) =>
  ifNoneMatch.trim() === "*" ||
  [...ifNoneMatch.matchAll(/(?:W\/)?("[^"]*")/g)].some(([, tag]) => tag === etag);

/**
 * A JSON answer of the stage, with an `ETag` that is a hash of its body. The browser keeps it and asks
 * again each time (`private, no-cache`): a request whose `If-None-Match` names it gets 304 without
 * the body.
 */
const stageJson = (body: unknown, ifNoneMatch: string | undefined) =>
  Effect.gen(function* () {
    const text = JSON.stringify(body);
    const digest = yield* Effect.promise(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    );
    const headers = {
      etag: `"${Base64Url.encode(new Uint8Array(digest))}"`,
      "cache-control": "private, no-cache",
      "x-content-type-options": "nosniff",
    };
    return ifNoneMatch !== undefined && noneMatchHolds(ifNoneMatch, headers.etag)
      ? HttpServerResponse.empty({ status: 304, headers })
      : HttpServerResponse.text(text, {
          contentType: "application/json; charset=utf-8",
          headers,
        });
  });

export const badRequest = (error: string) => json({ error }, 400);

const compareCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const sorted = (names: ReadonlyArray<string>) => [...names].sort((a, b) => a.localeCompare(b));

/** The query parameter `name` as a stack or stage name, or the 400 answer. */
export function storeName(url: URL, name: "stack" | "stage") {
  const value = url.searchParams.get(name) || null;
  return value === null
    ? badRequest(`The query parameter ${name} is missing`)
    : isDotSegment(value)
      ? badRequest(`The query parameter ${name} cannot be . or ..`)
      : value;
}

/** The stack and stage of a request, or the 400 answer. */
function stageOf(url: URL) {
  const stack = storeName(url, "stack");
  const stage = storeName(url, "stage");
  return typeof stack !== "string" ? stack : typeof stage !== "string" ? stage : { stack, stage };
}

/**
 * The answer to a `/api/*` request from the state that `state` reads. A failed read answers 502 with
 * its operation and status, and any other failure 500: no answer carries a token, a store body or an
 * error message from elsewhere. `ifNoneMatch` is the request's `If-None-Match`, which the stage
 * answers read.
 */
export const apiResponse = (
  url: URL,
  method: string,
  state: AlchemyState["Service"],
  signOut: string | null,
  ifNoneMatch: string | undefined,
) => {
  /** The fqns of a stage, in code-unit order for stable cursor pagination. */
  const resources = (stack: string, stage: string) =>
    Effect.map(state.list({ stack, stage }), (fqns) => [...fqns].sort(compareCodeUnits));

  /** The rows of `fqns` that have a state, in the order of `fqns`. */
  const rows = (stack: string, stage: string, fqns: ReadonlyArray<string>) =>
    Effect.forEach(fqns, (fqn) => state.get({ stack, stage, fqn }), {
      concurrency: ROW_CONCURRENCY,
    }).pipe(
      Effect.map((states) =>
        fqns.flatMap((fqn, index): StateRow[] => {
          const value = states[index];
          return value === undefined ? [] : [{ fqn, state: value }];
        }),
      ),
    );

  const answer = Effect.gen(function* () {
    if (url.pathname === "/api/session") {
      return json({ signOut });
    }
    if (url.pathname === "/api/health") {
      const version = yield* state.getVersion().pipe(Effect.orElseSucceed(() => null));
      return json(
        { ok: version !== null, stateStoreVersion: version },
        version === null ? 503 : 200,
      );
    }
    yield* state.getVersion();
    switch (url.pathname) {
      case "/api/stacks":
        return json({ stacks: sorted(yield* state.listStacks()) });
      case "/api/stages": {
        const stack = storeName(url, "stack");
        if (typeof stack !== "string") {
          return stack;
        }
        return json({ stack, stages: sorted(yield* state.listStages(stack)) });
      }
      case "/api/stage": {
        const named = stageOf(url);
        if (HttpServerResponse.isHttpServerResponse(named)) {
          return named;
        }
        const { stack, stage } = named;
        const [fqns, output] = yield* Effect.all(
          [resources(stack, stage), state.getOutput({ stack, stage })],
          { concurrency: 2 },
        );
        const page = fqns.slice(0, MAX_ROWS_PER_REQUEST);
        const records = (yield* rows(stack, stage, page)).map(rowRecord);
        const { outputUrls } = stageOutput(output);
        const lastFqn = page.at(-1);
        return yield* stageJson(
          fqns.length <= MAX_ROWS_PER_REQUEST || lastFqn === undefined
            ? {
                complete: true,
                ...assembleStagePayload({ stack, stage, rows: records, outputUrls }),
              }
            : {
                complete: false,
                stack,
                stage,
                totalResources: fqns.length,
                nextAfter: lastFqn,
                outputUrls,
                rows: records,
              },
          ifNoneMatch,
        );
      }
      case "/api/stage/rows": {
        const named = stageOf(url);
        if (HttpServerResponse.isHttpServerResponse(named)) {
          return named;
        }
        const { stack, stage } = named;
        const after = url.searchParams.get("after");
        if (after === null || after === "") {
          return badRequest("The query parameter after is missing");
        }
        const fqns = yield* resources(stack, stage);
        const remaining = fqns.filter((fqn) => fqn > after);
        const page = remaining.slice(0, MAX_ROWS_PER_REQUEST);
        const records = (yield* rows(stack, stage, page)).map(rowRecord);
        const lastFqn = page.at(-1);
        return yield* stageJson(
          {
            stack,
            stage,
            after,
            totalResources: fqns.length,
            nextAfter: remaining.length > page.length && lastFqn !== undefined ? lastFqn : null,
            rows: records,
          },
          ifNoneMatch,
        );
      }
      default:
        return json({ error: "Not found" }, 404);
    }
  });

  if (method !== "GET") {
    return Effect.succeed(json({ error: "Method not allowed" }, 405, { allow: "GET" }));
  }
  return answer.pipe(
    Effect.catchTag("StateStoreError", (error) =>
      Effect.logError(
        `The state store request ${error.operation} failed${error.status === null ? "" : ` with status ${error.status}`}`,
      ).pipe(
        Effect.as(
          json(
            {
              error: "The state store request failed",
              operation: error.operation,
              status: error.status,
            },
            502,
          ),
        ),
      ),
    ),
    // A fixed text: the name or message of an error, such as one of JSON.parse, can quote what it
    // read.
    Effect.catchCause(() =>
      Effect.logError("The dashboard API failed with an unexpected error").pipe(
        Effect.as(json({ error: "The dashboard failed" }, 500)),
      ),
    ),
  );
};

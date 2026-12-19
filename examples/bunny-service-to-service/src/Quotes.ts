// The backend: an Effect Edge Script that answers only callers holding the
// shared secret.
import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import { QuotesToken, TOKEN_HEADER } from "./resources.ts";

const QUOTES = [
  "Simplicity is prerequisite for reliability. — Edsger W. Dijkstra",
  "Make it work, make it right, make it fast. — Kent Beck",
  "Programs must be written for people to read. — Harold Abelson",
];

// The script is served through a pull zone: nothing it answers is cached.
const headers = { "cache-control": "no-store" };

/** Compare two strings without stopping at the first difference. */
const sameSecret = (given: string, expected: string) => {
  let difference = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) {
    difference |= (given.charCodeAt(i) || 0) ^ expected.charCodeAt(i);
  }
  return difference === 0;
};

/**
 * `GET /quote?n=` answers a quote to a request that carries the secret, and
 * `401` to any other. Its `*.bunny.run` hostname is public, so the check is
 * what keeps it private.
 */
export default class Quotes extends Bunny.Scripting.EdgeScript<Quotes>()(
  "Quotes",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Construction: stores the secret on this script.
    const token = yield* QuotesToken;
    const secret = yield* token.text;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://script");
        const expected = yield* secret;
        if (!sameSecret(request.headers[TOKEN_HEADER] ?? "", Redacted.value(expected))) {
          return yield* HttpServerResponse.json(
            { error: "unauthorized" },
            { status: 401, headers },
          );
        }
        if (url.pathname !== "/quote") {
          return yield* HttpServerResponse.json({ error: "not found" }, { status: 404, headers });
        }
        const n = Number(url.searchParams.get("n") ?? "0");
        const index = Number.isInteger(n) && n >= 0 ? n % QUOTES.length : 0;
        return yield* HttpServerResponse.json(
          { index, quote: QUOTES[index], servedBy: "quotes" },
          { headers },
        );
      }).pipe(Effect.orDie),
    };
  }),
) {}

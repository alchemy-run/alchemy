import { expect } from "bun:test";
import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Auth0.providers()),
  state: Alchemy.localState(),
});

/**
 * GET a URL and return its status and JSON body. A fresh workers.dev URL
 * answers 404/5xx for a few seconds; those are retried, other statuses are
 * returned as is.
 */
const getJson = (url: string) =>
  Effect.gen(function* () {
    const response = yield* Test.executeWhenReady(HttpClientRequest.get(url));
    return { status: response.status, body: (yield* response.json) as Record<string, any> };
  }).pipe(Effect.provide(FetchHttpClient.layer));

const stack = beforeAll(deploy(Stack), { timeout: 240_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 180_000 });

test(
  "the Gateway calls Quotes with its own token, and Quotes accepts it",
  Effect.gen(function* () {
    const { gatewayUrl } = yield* stack;
    const { status, body } = yield* getJson(`${gatewayUrl}/quote`);
    expect(status).toBe(200);
    expect(body.from).toEqual("quotes");
    expect(body.status).toBe(200);
    const answer = body.body as { quote: string; caller: string; client: string; scope: string };
    expect(answer.quote.length).toBeGreaterThan(0);
    // A Machine to Machine token of the Gateway's own application.
    expect(answer.caller).toEqual(`${answer.client}@clients`);
    expect(answer.scope).toEqual("read:quotes");
  }),
  { timeout: 120_000 },
);

test(
  "Quotes refuses a request without a token",
  Effect.gen(function* () {
    const { quotesUrl } = yield* stack;
    const { status, body } = yield* getJson(`${quotesUrl}/quote`);
    expect(status).toBe(401);
    expect(body.reason).toEqual("missing");
  }),
  { timeout: 120_000 },
);

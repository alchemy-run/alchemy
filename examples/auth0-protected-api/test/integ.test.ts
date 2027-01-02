import { expect } from "bun:test";
import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Auth0.providers()),
  state: Alchemy.localState(),
});

class TokenRequestFailed extends Data.TaggedError("TokenRequestFailed")<{
  readonly status: number;
}> {}

/**
 * Request a client-credentials token for the API as the Reporting
 * application. A grant created a moment ago can be refused once, so the
 * request is retried (bounded). The token is never logged.
 */
const requestToken = (out: {
  domain: string;
  clientId: string;
  clientSecret: Redacted.Redacted<string> | undefined;
  audience: string;
}) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(`https://${out.domain}/oauth/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          grant_type: "client_credentials",
          client_id: out.clientId,
          client_secret: out.clientSecret ? Redacted.value(out.clientSecret) : "",
          audience: out.audience,
        }),
      ),
    );
    if (response.status !== 200) {
      return yield* new TokenRequestFailed({ status: response.status });
    }
    return ((yield* response.json) as { access_token: string }).access_token;
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 5 }),
    Effect.provide(FetchHttpClient.layer),
  );

/**
 * `GET /orders` on the Worker, with an `Authorization` header when a token
 * is given. A fresh workers.dev URL answers 404/5xx for a few seconds; those
 * are retried, a 401/403 is returned as is.
 */
const getOrders = (url: string, token?: string) =>
  Effect.gen(function* () {
    const request = HttpClientRequest.get(`${url}/orders`);
    const response = yield* Test.executeWhenReady(
      token === undefined ? request : HttpClientRequest.bearerToken(request, token),
    );
    return { status: response.status, body: (yield* response.json) as Record<string, unknown> };
  }).pipe(Effect.provide(FetchHttpClient.layer));

/** Replace a JWT's payload with another one, keeping its header and signature. */
const tamper = (token: string) =>
  Effect.sync(() => {
    const [header, payload, signature] = token.split(".");
    const claims = JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8"));
    const forged = Buffer.from(
      JSON.stringify({ ...claims, scope: "read:orders write:orders" }),
    ).toString("base64url");
    return `${header}.${forged}.${signature}`;
  });

const stack = beforeAll(deploy(Stack), { timeout: 240_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 180_000 });

test(
  "a token Auth0 issued for the API is accepted, and the Worker reads its claims",
  Effect.gen(function* () {
    const out = yield* stack;
    const token = yield* requestToken(out);
    const { status, body } = yield* getOrders(out.url, token);
    expect(status).toBe(200);
    expect(body.caller).toEqual(`${out.clientId}@clients`);
    expect(body.client).toEqual(out.clientId);
    expect(body.scope).toEqual("read:orders");
  }),
  { timeout: 120_000 },
);

test(
  "a request without a token is refused with 401",
  Effect.gen(function* () {
    const out = yield* stack;
    const { status, body } = yield* getOrders(out.url);
    expect(status).toBe(401);
    expect(body.reason).toEqual("missing");
  }),
  { timeout: 120_000 },
);

test(
  "a tampered token is refused with 401",
  Effect.gen(function* () {
    const out = yield* stack;
    const token = yield* requestToken(out);
    const { status, body } = yield* getOrders(out.url, yield* tamper(token));
    expect(status).toBe(401);
    expect(body.reason).toEqual("signature");
  }),
  { timeout: 120_000 },
);

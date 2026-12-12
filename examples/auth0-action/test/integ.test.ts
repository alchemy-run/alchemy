import { expect } from "bun:test";
import * as Auth0 from "@alchemy.run/auth0";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";
import { ORG_CLAIM } from "../src/org-claim.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Auth0.providers(),
  state: Alchemy.localState(),
});

class TokenRequestFailed extends Data.TaggedError("TokenRequestFailed")<{
  readonly status: number;
}> {}

/**
 * Request a Machine to Machine token as the worker and return its claims
 * (the token itself is never returned or logged).
 */
const tokenClaims = (input: {
  domain: string;
  clientId: string;
  clientSecret: Redacted.Redacted<string> | undefined;
  audience: string;
}) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(`https://${input.domain}/oauth/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          grant_type: "client_credentials",
          client_id: input.clientId,
          client_secret: input.clientSecret ? Redacted.value(input.clientSecret) : "",
          audience: input.audience,
        }),
      ),
    );
    if (response.status !== 200) {
      return yield* new TokenRequestFailed({ status: response.status });
    }
    const body = (yield* response.json) as { access_token: string };
    return yield* Effect.sync(
      () =>
        JSON.parse(
          Buffer.from(body.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
        ) as Record<string, unknown>,
    );
  }).pipe(Effect.provide(FetchHttpClient.layer));

const stack = beforeAll(deploy(Stack), { timeout: 240_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 180_000 });

test(
  "the worker's token carries its organization's ID",
  Effect.gen(function* () {
    const out = yield* stack;
    // A new Action takes a few seconds to run on every token request.
    const claims = yield* tokenClaims(out).pipe(
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 4 }),
      Effect.repeat({
        schedule: Schedule.spaced("4 seconds"),
        until: (claims) => claims[ORG_CLAIM] !== undefined,
        times: 10,
      }),
    );
    expect(claims[ORG_CLAIM]).toEqual(out.organizationId);
    expect(claims.aud).toEqual(out.audience);
  }),
  { timeout: 120_000 },
);

import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";
import { TOKEN_HEADER } from "../src/resources.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

// Out-of-band calls to the bunny.net API use the credentials the deploy uses.
const BunnyApi = Layer.mergeAll(Bunny.BunnyAuth, Bunny.fromAuthProvider(), FetchHttpClient.layer);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

const scriptStatus = (id: number) =>
  scripting.getEdgeScript({ id }).pipe(
    Effect.map((script) => (script.Deleted === true ? "gone" : "found")),
    Effect.catchTag("EdgeScriptNotFound", () => Effect.succeed("gone")),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
    Effect.provide(BunnyApi),
  );

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const outputs = yield* stack;
    yield* destroy(Stack);
    if (outputs === undefined) return;
    expect(yield* scriptStatus(outputs.gatewayId)).toBe("gone");
    expect(yield* scriptStatus(outputs.quotesId)).toBe("gone");
  }),
  { timeout: 300_000 },
);

test(
  "the gateway relays a quote from the backend",
  Effect.gen(function* () {
    const { url } = yield* stack;
    // A new `*.bunny.run` hostname takes a few seconds to serve.
    const response = yield* HttpClient.get(`${url}/quote?n=1`).pipe(
      Effect.filterOrFail((response) => response.status === 200),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    expect(yield* response.json).toEqual({
      index: 1,
      quote: "Make it work, make it right, make it fast. — Kent Beck",
      servedBy: "quotes",
    });
  }),
  { timeout: 120_000 },
);

test(
  "the backend refuses a caller without the secret",
  Effect.gen(function* () {
    const { quotesUrl } = yield* stack;
    const anonymous = yield* HttpClient.get(`${quotesUrl}/quote`).pipe(
      Effect.filterOrFail((response) => response.status === 401),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    expect(yield* anonymous.json).toEqual({ error: "unauthorized" });

    const guessed = yield* HttpClient.execute(
      HttpClientRequest.get(`${quotesUrl}/quote`).pipe(
        HttpClientRequest.setHeader(TOKEN_HEADER, "not-the-secret"),
      ),
    );
    expect(guessed.status).toBe(401);
  }),
  { timeout: 120_000 },
);

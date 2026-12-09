import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Polar from "@alchemy.run/polar";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Polar.providers()),
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack), { timeout: 240_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 240_000 });

const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status < 300 ? response.json : Effect.fail(new Error(`HTTP ${response.status}`)),
    ),
    // A fresh workers.dev URL takes a few seconds to serve.
    Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
  );

test(
  "a user signs up, starts a checkout, and reports usage",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const base = url.replace(/\/+$/, "");
    const user = `example-${base
      .replace(/[^a-z0-9]/gi, "")
      .slice(-12)
      .toLowerCase()}`;

    // A leftover customer from an interrupted run.
    yield* HttpClient.execute(HttpClientRequest.delete(`${base}/customer?user=${user}`)).pipe(
      Effect.ignore,
    );

    const customer = (yield* send(
      HttpClientRequest.post(`${base}/signup?user=${user}&email=polar-test+${user}@alchemy.run`),
    )) as { id: string };
    expect(customer.id).toBeString();

    const checkout = (yield* send(HttpClientRequest.post(`${base}/checkout?user=${user}`))) as {
      url: string;
    };
    expect(checkout.url).toStartWith("https://");

    const call = (yield* send(HttpClientRequest.post(`${base}/call?user=${user}`))) as {
      inserted: number;
    };
    expect(call.inserted).toBe(1);

    // Nothing is paid yet, so no single sign-on.
    const entitled = (yield* send(HttpClientRequest.get(`${base}/entitled?user=${user}`))) as {
      sso: boolean;
    };
    expect(entitled.sso).toBe(false);

    yield* send(HttpClientRequest.delete(`${base}/customer?user=${user}`)).pipe(Effect.ignore);
  }),
  { timeout: 120_000 },
);

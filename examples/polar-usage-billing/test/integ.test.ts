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
      response.status === 204
        ? Effect.succeed(undefined)
        : response.status < 300
          ? response.json
          : Effect.fail(new Error(`HTTP ${response.status}`)),
    ),
    Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 4 }),
  );

test(
  "a user signs up, checks out, and is refused usage until they pay",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const base = url.replace(/\/+$/, "");
    // One customer per deployed Worker, so stages never share one.
    const user = `example-${new URL(base).hostname.split(".")[0]!.slice(-12)}`;
    const email = encodeURIComponent(`polar-test+${user}@alchemy.run`);

    // A fresh workers.dev URL takes a while to serve; wait for it once.
    yield* HttpClient.execute(HttpClientRequest.get(base)).pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? Effect.void : Effect.fail(new Error(`HTTP ${response.status}`)),
      ),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 40 }),
    );

    // A leftover customer from an interrupted run.
    yield* send(HttpClientRequest.delete(`${base}/customer?user=${user}`));

    const customer = (yield* send(
      HttpClientRequest.post(`${base}/signup?user=${user}&email=${email}`),
    )) as { id: string };
    expect(customer.id).toBeString();

    const checkout = (yield* send(HttpClientRequest.post(`${base}/checkout?user=${user}`))) as {
      url: string;
    };
    expect(checkout.url).toStartWith("https://");

    // No subscription yet, so no included tokens: usage is refused.
    const refused = yield* HttpClient.execute(
      HttpClientRequest.post(`${base}/generate?user=${user}&tokens=77`),
    );
    expect(refused.status).toBe(402);

    const usage = (yield* send(HttpClientRequest.get(`${base}/usage?user=${user}`))) as {
      left: number;
    };
    expect(usage.left).toBe(0);

    const plan = (yield* send(HttpClientRequest.get(`${base}/plan?user=${user}`))) as {
      plan: string;
    };
    expect(plan.plan).toBe("free");

    const portal = (yield* send(HttpClientRequest.post(`${base}/portal?user=${user}`))) as {
      url: string;
    };
    expect(portal.url).toStartWith("https://");

    yield* send(HttpClientRequest.delete(`${base}/customer?user=${user}`));
  }),
  { timeout: 240_000 },
);

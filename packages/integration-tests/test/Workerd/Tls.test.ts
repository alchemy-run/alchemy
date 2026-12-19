import * as Docker from "@alchemy.run/docker";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";
import { CERTIFICATE } from "./fixtures/tls/certificate.ts";
import TlsWorker from "./fixtures/tls/worker.ts";

const testOptions = { providers: Layer.mergeAll(Docker.providers(), Workerd.providers()) };
const { test } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdTls", import.meta.url);

/** A `fetch` that trusts the suite's certificate, and nothing else new. */
const trustingFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  fetch(input, { ...init, tls: { ca: CERTIFICATE } } as RequestInit)) as typeof fetch;

describe.skipIf(!!process.env.FAST)(
  "workerd TLS",
  { tags: ["provider:workerd", "provider:docker", "local"] },
  () => {
    test(
      "a pool given a certificate serves its Workers over TLS, with the key from its secrets",
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        yield* stack.destroy();
        const { url } = yield* stack.deploy(
          Effect.gen(function* () {
            const worker = yield* TlsWorker;
            return { url: worker.url };
          }),
        );
        expect(url).toMatch(/^https:\/\/localhost:\d+$/);

        const body = yield* HttpClient.get(url).pipe(
          Effect.flatMap((response) => response.text),
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
          // The client reads its `fetch` as each request is sent.
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.Fetch, trustingFetch),
        );
        expect(body).toBe("over tls");

        yield* stack.destroy();
      }),
      { timeout: 600_000 },
    );
  },
);

import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Turso from "@alchemy.run/turso";
import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import RelationalWorker from "./fixtures/relational-worker.ts";
import type { Outcome } from "./relational.ts";

class NotReady extends Data.TaggedError("NotReady")<{ readonly message: string }> {}

// A fresh URL takes a moment to serve.
export const json = (url: string) =>
  HttpClient.execute(HttpClientRequest.get(url)).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(new NotReady({ message: `${response.status}: ${body.slice(0, 2000)}` })),
          ),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotReady",
      schedule: Schedule.spaced("3 seconds"),
      times: 8,
    }),
  );

/** Every case a deployed fixture runs under `path`, and which of them failed. */
export const failuresOf = (url: string, path: string) =>
  Effect.gen(function* () {
    const { cases } = (yield* json(url)) as { readonly cases: number };
    const failed: Array<string> = [];
    for (let n = 0; n < cases; n++) {
      const outcome = (yield* json(`${url}${path}/${n}`)) as Outcome;
      if (outcome.failed !== undefined) failed.push(`${outcome.name}: ${outcome.failed}`);
    }
    return failed;
  });

const providers = Layer.mergeAll(Cloudflare.providers(), Turso.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "OntologyRelationalStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* RelationalWorker;
    return { url: worker.url.as<string>() };
  }),
);

describe("Ontology in the SQLite a Worker reaches", () => {
  const stack = beforeAll(deploy(Stack));
  afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

  test(
    "D1 answers every store case as the in-memory store does",
    Effect.gen(function* () {
      const { url } = yield* stack;
      expect(yield* failuresOf(url, "/d1")).toEqual([]);
    }),
    {
      tags: ["provider:cloudflare", "provider:cloudflare:d1", "live"],
      timeout: 600_000,
    },
  );

  test(
    "a Durable Object's SQLite answers every store case as the in-memory store does",
    Effect.gen(function* () {
      const { url } = yield* stack;
      expect(yield* failuresOf(url, "/object")).toEqual([]);
    }),
    {
      tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
      timeout: 600_000,
    },
  );

  test(
    "Turso answers every store case as the in-memory store does",
    Effect.gen(function* () {
      const { url } = yield* stack;
      expect(yield* failuresOf(url, "/turso")).toEqual([]);
    }),
    {
      tags: ["provider:turso", "provider:turso:database", "provider:cloudflare", "live"],
      timeout: 600_000,
    },
  );
});

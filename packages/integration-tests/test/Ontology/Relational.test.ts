import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Turso from "@alchemy.run/turso";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import RelationalWorker from "./fixtures/relational-worker.ts";
import { failuresOf } from "./relational.ts";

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

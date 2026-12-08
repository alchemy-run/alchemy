import * as Docker from "@alchemy.run/docker";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";
import CatalogV1 from "./fixtures/d1/worker-v1.ts";
import CatalogV2 from "./fixtures/d1/worker-v2.ts";

const testOptions = { providers: Layer.mergeAll(Docker.providers(), Workerd.providers()) };
const { test } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdD1Migrations", import.meta.url);

const getJson = <T>(url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<T>)
        : Effect.fail(new Error(`${url} answered ${response.status}`)),
    ),
    // The swarm publishes the port before every node answers on it.
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
  );

/** The catalog Worker with one migration (`v1`) or two (`v2`). */
const catalog = (version: "v1" | "v2") =>
  Effect.gen(function* () {
    const worker = yield* version === "v1" ? CatalogV1 : CatalogV2;
    return { url: worker.url };
  });

describe.skipIf(!!process.env.FAST)(
  "workerd D1 migrations",
  { tags: ["provider:workerd", "provider:workerd:d1", "provider:docker", "local"] },
  () => {
    test(
      "a database's migrations are applied once, by the pool that serves it",
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        yield* stack.destroy();

        const first = yield* stack.deploy(catalog("v1"));
        expect(yield* getJson<string[]>(`${first.url}/tables`)).toEqual(["items"]);
        expect(yield* getJson<string[]>(`${first.url}/history`)).toEqual(["0001_items.sql"]);

        // A row the first migration's table holds: running the file again would fail.
        yield* HttpClient.get(`${first.url}/add`);
        expect(yield* getJson<{ items: number }>(`${first.url}/items`)).toEqual({ items: 1 });

        // Nothing changed: nothing is planned.
        const unchanged = yield* stack.plan(catalog("v1"));
        expect(unchanged.resources.CatalogPoolMigrations?.action).toEqual("noop");

        // One file more: an update, in place.
        const pending = yield* stack.plan(catalog("v2"));
        expect(pending.resources.CatalogPoolMigrations?.action).toEqual("update");

        const second = yield* stack.deploy(catalog("v2"));
        expect(yield* getJson<string[]>(`${second.url}/tables`)).toEqual(["items", "tags"]);
        expect(yield* getJson<string[]>(`${second.url}/history`)).toEqual([
          "0001_items.sql",
          "0002_tags.sql",
        ]);
        // Only the new file ran: the row is still there.
        expect(yield* getJson<{ items: number }>(`${second.url}/items`)).toEqual({ items: 1 });

        const settled = yield* stack.plan(catalog("v2"));
        expect(settled.resources.CatalogPoolMigrations?.action).toEqual("noop");

        yield* stack.destroy();
      }),
      { timeout: 600_000 },
    );
  },
);

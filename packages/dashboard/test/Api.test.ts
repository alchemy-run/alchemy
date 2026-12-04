import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "vitest";
import { fleetStage } from "../dev/Fixtures.ts";
import { mockStateStore, serveDashboard, storeClient } from "../dev/MockStateStore.ts";
import { DashboardApi } from "../ui/DashboardApi.ts";

const ORIGIN = "https://dashboard.example";

/**
 * Runs `use` with the UI's API client over a `fetch` whose every request answers `answer`, and
 * records each path, such as `/api/stacks`. The browser resolves the client's paths against the
 * page; here, `ORIGIN`.
 */
async function withApi<A, E>(
  answer: (request: Request) => Promise<Response>,
  use: (api: DashboardApi["Service"]) => Effect.Effect<A, E>,
) {
  const paths: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    paths.push(`${url.pathname}${url.search}`);
    return answer(request);
  };
  const client = Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, HttpClient.mapRequest(HttpClientRequest.prependUrl(ORIGIN))),
  ).pipe(Layer.provide(FetchHttpClient.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* () {
      return yield* use(yield* DashboardApi);
    }).pipe(
      Effect.provide(DashboardApi.layerHttp.pipe(Layer.provide(client))),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    ),
  );
  return { exit, paths };
}

const failureOf = async (answer: (request: Request) => Promise<Response>) => {
  const { exit } = await withApi(answer, (api) => Effect.flip(api.stacks));
  return exit._tag === "Success" ? exit.value.message : "succeeded";
};

const json = (body: string) =>
  new Response(body, { headers: { "content-type": "application/json" } });

describe("the UI's API client", () => {
  it("fails with what to do when a 200 answer is a page, such as the Access login", async () => {
    const page = new Response("<!doctype html><title>Sign in</title>", {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    expect(await failureOf(async () => page)).toMatch(/Cloudflare Access login page/);
  });

  it("fails on JSON that does not parse or that has another shape", async () => {
    expect(await failureOf(async () => json(`{"stacks": [`))).toMatch(/does not parse/);
    expect(await failureOf(async () => json(JSON.stringify({ stacks: [1] })))).toMatch(
      /another shape/,
    );
  });

  it("says what to do when the store refuses the token", async () => {
    const refused = json(JSON.stringify({ error: "The state store request failed", status: 401 }));
    expect(
      await failureOf(
        async () => new Response(refused.body, { status: 502, headers: refused.headers }),
      ),
    ).toMatch(/refused the dashboard's token \(401\)/);
  });

  it("gives the router's message without a number when the store gave no status", async () => {
    const down = storeClient(async () => {
      throw new TypeError("down");
    });
    expect(await failureOf((request) => serveDashboard(request, down))).toBe(
      "The state store request failed",
    );
  });

  it("reads a large stage in batches through the router, then again with 304s until a row changes", async () => {
    let rows = fleetStage(32);
    const store = mockStateStore({
      "acme/fleet": {
        prod: {
          get rows() {
            return rows;
          },
        },
      },
    });
    const state = storeClient(store);
    const statuses: number[] = [];
    const { exit, paths } = await withApi(
      async (request) => {
        const response = await serveDashboard(request, state);
        statuses.push(response.status);
        return response;
      },
      (api) =>
        Effect.gen(function* () {
          const first = yield* api.stage("acme/fleet", "prod");
          const same = yield* api.stage("acme/fleet", "prod");
          rows = rows.map((row) =>
            row.fqn === "Worker 30" ? { ...row, status: "updating" } : row,
          );
          const updated = yield* api.stage("acme/fleet", "prod");
          return { first, same, updated };
        }),
    );
    const batches = [
      "/api/stage?stack=acme%2Ffleet&stage=prod",
      "/api/stage/rows?stack=acme%2Ffleet&stage=prod&after=Cache+19",
      "/api/stage/rows?stack=acme%2Ffleet&stage=prod&after=Worker+06",
      "/api/stage/rows?stack=acme%2Ffleet&stage=prod&after=Worker+26",
    ];
    expect(paths).toEqual([...batches, ...batches, ...batches]);
    expect(statuses).toEqual([200, 200, 200, 200, 304, 304, 304, 304, 304, 304, 304, 200]);
    expect(exit._tag).toBe("Success");
    if (exit._tag === "Success") {
      const { first, same, updated } = exit.value;
      expect(first.changed).toBe(true);
      expect(first.payload.resources).toHaveLength(65);
      expect(first.payload.diagram.boxes).toHaveLength(65);
      expect(first.payload.diagram.lines).toHaveLength(64);
      expect(same).toEqual({ payload: first.payload, changed: false });
      expect(same.payload).toBe(first.payload);
      expect(updated.changed).toBe(true);
      expect(
        updated.payload.resources.find((resource) => resource.fqn === "Worker 30")?.status,
      ).toBe("updating");
    }
  });
});

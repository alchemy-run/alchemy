import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_SECRETS, fleetStage } from "../dev/Fixtures.ts";
import { MOCK_TOKEN, mockStateStore, serveDashboard, storeClient } from "../dev/MockStateStore.ts";
import {
  assembleStagePayload,
  parseWithoutSecretValues,
  rowRecord,
} from "../src/internal/Sanitize.ts";
import { StageAnswer, StageRows } from "../src/internal/Schema.ts";
import { SUPPORTED_VERSION } from "../src/internal/StateStore.ts";
import { AlchemyState, Gate } from "../src/Services.ts";

type Handler = (request: Request) => Promise<Response>;

/** `answer` behind a store of the supported version, as each request first checks it. */
const versioned =
  (answer: Handler): Handler =>
  async (request) =>
    new URL(request.url).pathname === "/version"
      ? Response.json({ version: SUPPORTED_VERSION })
      : answer(request);

const request = (path: string, method = "GET") =>
  new Request(`https://dashboard.example${path}`, { method });

const call = async (path: string, store: Handler = mockStateStore(), method = "GET") => {
  const response = await serveDashboard(request(path, method), storeClient(store));
  const body: unknown = await response.json();
  return { status: response.status, body, text: JSON.stringify(body), headers: response.headers };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("alchemyDashboard", () => {
  it("answers 403 to a request that the gate refuses or fails on, before it reads the state", async () => {
    const reads: string[] = [];
    const state = storeClient(async (sent) => {
      reads.push(sent.url);
      return mockStateStore()(sent);
    });
    for (const admits of [
      () => Effect.succeed(undefined),
      () => Effect.die(new Error("gate down")),
    ]) {
      const response = await serveDashboard(request("/api/stacks"), state, Gate.of({ admits }));
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(reads).toEqual([]);
  });

  it("answers 404 outside /api", async () => {
    const response = await serveDashboard(request("/"), storeClient(mockStateStore()));
    expect(response.status).toBe(404);
  });

  it("reads no state from a store of a version that the client does not read", async () => {
    const paths: string[] = [];
    const store: Handler = async (sent) => {
      paths.push(new URL(sent.url).pathname);
      return new URL(sent.url).pathname === "/version"
        ? Response.json({ version: SUPPORTED_VERSION + 1 })
        : mockStateStore()(sent);
    };
    for (const path of ["/api/stacks", "/api/stage?stack=acme%2Fweb&stage=prod"]) {
      expect(await call(path, store)).toMatchObject({
        status: 502,
        body: { operation: "getVersion", status: null },
      });
    }
    expect(paths).toEqual(["/version", "/version"]);
  });

  it("reads the store's token once for a request, and again for the next request", async () => {
    let reads = 0;
    const sent: Request[] = [];
    const state = storeClient(
      async (toStore) => {
        sent.push(toStore);
        return mockStateStore()(toStore);
      },
      Effect.sync(() => {
        reads++;
        return Redacted.make(MOCK_TOKEN);
      }),
    );
    const stage = "/api/stage?stack=acme%2Fplatform%2Fapi&stage=prod";
    expect((await serveDashboard(request(stage), state)).status).toBe(200);
    // The list of rows, the output and seven rows.
    expect(sent.filter((toStore) => toStore.headers.has("authorization"))).toHaveLength(9);
    expect(reads).toBe(1);
    await serveDashboard(request(stage), state);
    expect(reads).toBe(2);
  });

  it("reads at most 8 rows at once, in the order of the fqns", async () => {
    const fqns = Array.from({ length: 20 }, (_, index) => `Row${String(index).padStart(2, "0")}`);
    let inFlight = 0;
    let most = 0;
    const { status, body } = await call(
      "/api/stage?stack=s&stage=prod",
      versioned(async (sent) => {
        const path = new URL(sent.url).pathname;
        if (path.endsWith("/resources")) {
          return Response.json([...fqns].reverse());
        }
        if (path.endsWith("/output")) {
          return new Response("");
        }
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        inFlight--;
        const fqn = decodeURIComponent(decodeURIComponent(path.split("/").at(-1) ?? ""));
        return Response.json({ logicalId: fqn, resourceType: "Cloudflare.Worker" });
      }),
    );
    expect(status).toBe(200);
    expect(most).toBe(8);
    const answer = Schema.decodeUnknownSync(StageAnswer)(body);
    expect(answer.complete ? answer.resources.map((resource) => resource.fqn) : []).toEqual(fqns);
  });
});

describe("the dashboard API", () => {
  it("answers health with the store version, or 503 when the store is down or too new", async () => {
    expect(await call("/api/health")).toMatchObject({
      status: 200,
      body: { ok: true, stateStoreVersion: SUPPORTED_VERSION },
    });
    const down = await call("/api/health", async () => {
      throw new TypeError("down");
    });
    expect(down).toMatchObject({ status: 503, body: { ok: false, stateStoreVersion: null } });
    const newer = await call("/api/health", async () =>
      Response.json({ version: SUPPORTED_VERSION + 1 }),
    );
    expect(newer).toMatchObject({ status: 503, body: { ok: false, stateStoreVersion: null } });
  });

  it("lists stacks and the stages of a stack whose name holds /", async () => {
    const stacks = await call("/api/stacks");
    expect(stacks.body).toEqual({
      stacks: [
        "acme/accounts",
        "acme/fleet",
        "acme/library",
        "acme/mail",
        "acme/platform/api",
        "acme/web",
        "empty",
        "tools/nightly",
      ],
    });
    expect(stacks.headers.get("cache-control")).toBe("no-store");
    const stages = await call(`/api/stages?stack=${encodeURIComponent("acme/platform/api")}`);
    expect(stages.body).toEqual({ stack: "acme/platform/api", stages: ["pr-12", "prod"] });
  });

  it("answers a small stage whole, in one request", async () => {
    const { status, body } = await call("/api/stage?stack=acme%2Fplatform%2Fapi&stage=prod");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      complete: true,
      stack: "acme/platform/api",
      stage: "prod",
    });
    expect(Schema.is(StageAnswer)(body)).toBe(true);
  });

  it("answers a stage with an ETag, and 304 with no body to an If-None-Match that names it", async () => {
    const path = "/api/stage?stack=acme%2Fweb&stage=prod";
    const get = (ifNoneMatch?: string, store = mockStateStore()) =>
      serveDashboard(
        new Request(`https://dashboard.example${path}`, {
          headers: ifNoneMatch === undefined ? {} : { "if-none-match": ifNoneMatch },
        }),
        storeClient(store),
      );
    const first = await get();
    const etag = first.headers.get("etag") ?? "";
    expect(first.status).toBe(200);
    expect(etag).toMatch(/^"[\w-]{43}"$/);
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    // RFC 9110: If-None-Match compares weakly, and may list tags or be *.
    for (const ifNoneMatch of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
      const again = await get(ifNoneMatch);
      expect(again.status).toBe(304);
      expect(await again.text()).toBe("");
      expect(again.headers.get("etag")).toBe(etag);
      expect(again.headers.get("cache-control")).toBe("private, no-cache");
    }
    expect((await get('"other"')).status).toBe(200);
    const updated = await get(
      etag,
      mockStateStore({ "acme/web": { prod: { rows: fleetStage(1) } } }),
    );
    expect(updated.status).toBe(200);
    expect(updated.headers.get("etag")).not.toBe(etag);
  });

  it("answers 400 for a missing query parameter or a name of . or ..", async () => {
    expect(await call("/api/stages")).toMatchObject({ status: 400 });
    expect(await call("/api/stage?stack=a")).toMatchObject({
      status: 400,
      body: { error: "The query parameter stage is missing" },
    });
    expect(await call("/api/stage?stage=prod&stack=")).toMatchObject({ status: 400 });
    for (const path of [
      "/api/stages?stack=..",
      "/api/stage?stack=.&stage=prod",
      "/api/stage?stack=acme%2Fweb&stage=..",
      "/api/stage/rows?stack=..&stage=prod&after=Cache+00",
    ]) {
      expect(await call(path)).toMatchObject({ status: 400 });
    }
  });

  it("answers 502 when the store lists a . or .. resource fqn", async () => {
    const badStore = versioned(async (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/resources")) {
        return Response.json(["."]);
      }
      return new Response("");
    });
    expect(await call("/api/stage?stack=acme%2Fweb&stage=prod", badStore)).toMatchObject({
      status: 502,
      body: { error: "The state store request failed", operation: "getState", status: null },
    });
  });

  it("answers 400 for missing after, and the 20 rows after it", async () => {
    const rows = (query: string) => call(`/api/stage/rows?stack=acme%2Ffleet&stage=prod&${query}`);
    for (const query of ["", "after="]) {
      expect(await rows(query)).toMatchObject({ status: 400 });
    }
    expect(await rows("after=Cache+00")).toMatchObject({
      status: 200,
      body: { after: "Cache 00", nextAfter: "Cache 20" },
    });
    expect(await rows("after=Worker+28")).toMatchObject({
      status: 200,
      body: { after: "Worker 28", totalResources: 65, nextAfter: null },
    });
  });

  it("reads a stage of 65 resources in batches of at most 25 store calls each", async () => {
    const store = mockStateStore({ "acme/fleet": { prod: { rows: fleetStage(32) } } });
    /** The calls to STATE_STORE of each HTTP request. */
    const counts: number[] = [];
    const get = async (path: string) => {
      let calls = 0;
      const response = await serveDashboard(
        request(path),
        storeClient(async (sent) => {
          calls++;
          return store(sent);
        }),
      );
      counts.push(calls);
      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      return body;
    };

    const first = Schema.decodeUnknownSync(StageAnswer)(
      await get("/api/stage?stack=acme%2Ffleet&stage=prod"),
    );
    if (first.complete) {
      throw new Error("A stage of 65 resources needs more than one request");
    }
    expect(first).toMatchObject({ totalResources: 65, nextAfter: "Cache 19" });
    const rows = [...first.rows];
    for (let after: string | null = first.nextAfter; after !== null;) {
      const batch = Schema.decodeUnknownSync(StageRows)(
        await get(
          `/api/stage/rows?stack=acme%2Ffleet&stage=prod&after=${encodeURIComponent(after)}`,
        ),
      );
      rows.push(...batch.rows);
      after = batch.nextAfter;
    }
    expect(counts).toEqual([23, 22, 22, 7]);
    expect(Math.max(...counts)).toBeLessThanOrEqual(25);

    const payload = assembleStagePayload({
      stack: "acme/fleet",
      stage: "prod",
      rows,
      outputUrls: first.outputUrls,
    });
    expect(payload.resources).toHaveLength(65);
    expect(payload.diagram.boxes).toHaveLength(65);
    expect(payload.diagram.lines).toHaveLength(64);
    expect(payload.diagram.lines).toContainEqual({
      from: "Worker 31",
      to: "Cache 31",
      labels: ["CACHE"],
    });
    expect(payload.diagram.lines).toContainEqual({ from: "Worker 00", to: "Db", labels: ["DB"] });
    // The batches give the payload that all rows read at once give.
    const states = fleetStage(32).map((row) => ({
      fqn: row.fqn,
      state: parseWithoutSecretValues(JSON.stringify(row)),
    }));
    expect(payload).toEqual(
      assembleStagePayload({
        stack: "acme/fleet",
        stage: "prod",
        rows: states.map(rowRecord),
        outputUrls: [],
      }),
    );
  });

  it("does not skip surviving resources when a resource is removed between pages", async () => {
    const full = fleetStage(32);
    let current = [...full];
    const fetchPage = async (path: string) => {
      const store = mockStateStore({ "acme/fleet": { prod: { rows: current } } });
      const response = await serveDashboard(request(path), storeClient(store));
      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      return body;
    };

    const first = Schema.decodeUnknownSync(StageAnswer)(
      await fetchPage("/api/stage?stack=acme%2Ffleet&stage=prod"),
    );
    if (first.complete) {
      throw new Error("Expected multiple pages");
    }
    // Remove an earlier resource before reading the next page.
    current = full.filter((row) => row.fqn !== "Cache 00");
    const byFqn = new Map(first.rows.map((row) => [row.fqn, row] as const));
    for (let after: string | null = first.nextAfter; after !== null;) {
      const batch = Schema.decodeUnknownSync(StageRows)(
        await fetchPage(
          `/api/stage/rows?stack=acme%2Ffleet&stage=prod&after=${encodeURIComponent(after)}`,
        ),
      );
      for (const row of batch.rows) {
        byFqn.set(row.fqn, row);
      }
      after = batch.nextAfter;
    }
    for (const surviving of current) {
      expect(byFqn.has(surviving.fqn)).toBe(true);
    }
  });

  it("answers 502 for a failed store request without its token or body", async () => {
    const leaky: Handler = async (sent) =>
      new Response(`${sent.headers.get("authorization") ?? ""} ${FIXTURE_SECRETS.join(" ")}`, {
        status: 500,
      });
    for (const path of ["/api/stacks", "/api/stages?stack=a", "/api/stage?stack=a&stage=b"]) {
      for (const store of [leaky, versioned(leaky)]) {
        const { status, body, text } = await call(path, store);
        expect(status).toBe(502);
        expect(body).toMatchObject({ error: "The state store request failed", status: 500 });
        for (const secret of [MOCK_TOKEN, ...FIXTURE_SECRETS]) {
          expect(text).not.toContain(secret);
        }
      }
    }
    const refused = await call(
      "/api/stacks",
      versioned(async () => new Response("", { status: 401 })),
    );
    expect(refused.body).toEqual({
      error: "The state store request failed",
      operation: "listStacks",
      status: 401,
    });
  });

  it("logs a fixed text for an unexpected error, never its name or message", async () => {
    const sentinel = "secret-sentinel-in-error-name";
    // Effect's logger writes a line with `console.log`: the time and the level, then the message.
    const logged: unknown[][] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    const client = storeClient(mockStateStore());
    const broken = AlchemyState.of({
      ...client,
      listStacks: () =>
        Effect.sync(() => {
          const error = new Error(sentinel);
          error.name = sentinel;
          throw error;
        }),
    });
    const response = await serveDashboard(request("/api/stacks"), broken);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(sentinel);
    expect(JSON.stringify(logged)).not.toContain(sentinel);
    expect(logged).toEqual([
      [expect.stringContaining("ERROR"), "The dashboard API failed with an unexpected error"],
    ]);
  });

  it("answers 404 for another path and 405 for another method", async () => {
    expect(await call("/api/nothing")).toMatchObject({ status: 404 });
    expect(await call("/api/stacks", mockStateStore(), "POST")).toMatchObject({ status: 405 });
  });
});

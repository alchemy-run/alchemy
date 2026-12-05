import { STATE_STORE_VERSION } from "@alchemy.run/cloudflare/StateStore/Api";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { MOCK_TOKEN, mockStateStore, storeClient } from "../dev/MockStateStore.ts";
import { OLDEST_READ_VERSION, SUPPORTED_VERSION } from "../src/internal/StateStore.ts";
import { StateStoreError } from "../src/Services.ts";

type Handler = (request: Request) => Promise<Response>;

/** `answer` behind a store of the supported version. */
const versioned =
  (answer: Handler): Handler =>
  async (request) =>
    new URL(request.url).pathname === "/version"
      ? Response.json({ version: SUPPORTED_VERSION })
      : answer(request);

/** A client whose requests `answer` serves, and the requests it sent. */
function recording(answer: Handler = mockStateStore()) {
  const requests: Request[] = [];
  const client = storeClient(async (request) => {
    requests.push(request);
    return answer(request);
  });
  return { client, requests, paths: () => requests.map((r) => new URL(r.url).pathname) };
}

const run = <A>(effect: Effect.Effect<A, StateStoreError>) => Effect.runPromise(effect);
const failure = <A>(effect: Effect.Effect<A, StateStoreError>) =>
  Effect.runPromise(Effect.flip(effect));

describe("stateStoreClient", () => {
  it("reads the version of the store that this Alchemy deploys", () => {
    expect(SUPPORTED_VERSION).toBe(STATE_STORE_VERSION);
  });

  it("encodes the stack and stage once, and the fqn twice", async () => {
    const { client, paths } = recording(
      versioned(async (request) =>
        request.url.endsWith("/stages") ? Response.json([]) : new Response(""),
      ),
    );
    await run(client.get({ stack: "acme/platform/api", stage: "pr/1", fqn: "Jobs/Queue 50%" }));
    await run(client.getOutput({ stack: "acme/platform/api", stage: "pr/1" }));
    await run(client.listStages("acme/platform/api"));
    expect(paths()).toEqual([
      "/state/stacks/acme%2Fplatform%2Fapi/stages/pr%2F1/resources/Jobs%252FQueue%252050%2525",
      "/state/stacks/acme%2Fplatform%2Fapi/stages/pr%2F1/output",
      "/state/stacks/acme%2Fplatform%2Fapi/stages",
    ]);
  });

  it("refuses a stack, stage or fqn of . or .., which the URL would remove", async () => {
    const { client, requests } = recording();
    for (const name of [".", ".."]) {
      expect(await failure(client.listStages(name))).toBeInstanceOf(StateStoreError);
      expect(await failure(client.list({ stack: "acme/web", stage: name }))).toBeInstanceOf(
        StateStoreError,
      );
      expect(
        await failure(client.get({ stack: "acme/web", stage: "prod", fqn: name })),
      ).toBeInstanceOf(StateStoreError);
    }
    expect(requests).toEqual([]);
  });

  it("reads a row with / and % in its fqn from the store", async () => {
    const { client } = recording();
    const state = await run(
      client.get({ stack: "acme/platform/api", stage: "prod", fqn: "Jobs/Queue 50%" }),
    );
    expect(state).toMatchObject({
      logicalId: "Queue 50%",
      resourceType: "Cloudflare.Queues.Queue",
    });
  });

  it("reads an empty answer as undefined", async () => {
    const { client } = recording(versioned(async () => new Response("  \n")));
    expect(await run(client.get({ stack: "a", stage: "b", fqn: "c" }))).toBeUndefined();
    expect(await run(client.getOutput({ stack: "a", stage: "b" }))).toBeUndefined();
  });

  it("sends the token on every /state request and none on /version", async () => {
    const { client, requests } = recording();
    await run(client.getVersion());
    await run(client.listStacks());
    await run(client.list({ stack: "acme/platform/api", stage: "prod" }));
    const [version, ...state] = requests;
    expect(new URL(version?.url ?? "").pathname).toBe("/version");
    expect(version?.headers.get("authorization")).toBeNull();
    expect(state).toHaveLength(2);
    for (const request of state) {
      expect(new URL(request.url).pathname).toMatch(/^\/state\//);
      expect(request.headers.get("authorization")).toBe(`Bearer ${MOCK_TOKEN}`);
    }
  });

  it("accepts the store versions that it reads, and no other", async () => {
    const store = (value: number) =>
      recording(async (request) =>
        new URL(request.url).pathname === "/version"
          ? Response.json({ version: value })
          : mockStateStore()(request),
      ).client;
    for (const read of [OLDEST_READ_VERSION, SUPPORTED_VERSION]) {
      expect(await run(store(read).getVersion())).toBe(read);
    }
    for (const other of [OLDEST_READ_VERSION - 1, SUPPORTED_VERSION + 1]) {
      expect(await failure(store(other).getVersion())).toMatchObject({
        operation: "getVersion",
        status: null,
      });
    }
  });

  it("fails with the operation and status only", async () => {
    const body = `token ${MOCK_TOKEN} and state {"text":"secret"}`;
    const { client } = recording(versioned(async () => new Response(body, { status: 500 })));
    const error = await failure(client.listStacks());
    expect(error).toBeInstanceOf(StateStoreError);
    expect(error).toMatchObject({ operation: "listStacks", status: 500 });
    expect(JSON.stringify(error)).not.toContain(MOCK_TOKEN);
    expect(JSON.stringify(error)).not.toContain("secret");
  });

  it("fails without status when the store cannot be reached or answers no JSON", async () => {
    const down = storeClient(async () => {
      throw new TypeError(`fetch failed for ${MOCK_TOKEN}`);
    });
    expect(await failure(down.listStacks())).toMatchObject({ status: null });
    const { client } = recording(versioned(async () => new Response(`{"text":"secret`)));
    const error = await failure(client.get({ stack: "a", stage: "b", fqn: "c" }));
    expect(error).toMatchObject({ operation: "getState", status: null });
    expect(JSON.stringify(error)).not.toContain("secret");
  });
});

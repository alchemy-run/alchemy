import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import Stack from "../alchemy.run.ts";
import { JobApi } from "../src/JobApi.ts";
import { JOB_DIRECTORY } from "../src/resources.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

// Out-of-band calls to the bunny.net API use the credentials the deploy uses.
const BunnyApi = Layer.mergeAll(Bunny.BunnyAuth, Bunny.fromAuthProvider(), FetchHttpClient.layer);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const outputs = yield* stack;
    yield* destroy(Stack);
    if (outputs === undefined) return;
    const status = yield* scripting.getEdgeScript({ id: outputs.scriptId }).pipe(
      Effect.map((script) => (script.Deleted === true ? "gone" : "found")),
      Effect.catchTag("EdgeScriptNotFound", () => Effect.succeed("gone")),
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (status) => status === "gone",
        times: 10,
      }),
      Effect.provide(BunnyApi),
    );
    expect(status).toBe("gone");
  }),
  { timeout: 300_000 },
);

/** A typed client derived from the same `JobApi` the script serves. */
const client = Effect.gen(function* () {
  const { url } = yield* stack;
  return yield* HttpApiClient.make(JobApi, { baseUrl: url });
});

/** The job's file as the storage zone holds it, read with the zone's own password. */
const storedJob = (id: string) =>
  Effect.gen(function* () {
    const { zoneName, region, password } = yield* stack;
    return yield* storage
      .downloadFile({ storageZoneName: zoneName, path: `${JOB_DIRECTORY}${id}.json` })
      .pipe(
        Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
        Effect.map((text) => JSON.parse(text) as unknown),
        Effect.catchTag("ObjectNotFound", () => Effect.succeed(undefined)),
        Effect.provide(
          Bunny.storageCredentials({ password: password as Redacted.Redacted<string>, region }),
        ),
      );
  });

test(
  "serves the health endpoint",
  Effect.gen(function* () {
    const api = yield* client;
    // A new `*.bunny.run` hostname takes a few seconds to serve.
    const health = yield* api.Jobs.health().pipe(
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    expect(health).toBe("ok");
  }),
  { timeout: 120_000 },
);

test(
  "creates, reads, lists, and deletes a job in Edge Storage",
  Effect.gen(function* () {
    const api = yield* client;
    const content = "render the quarterly report";

    const created = yield* api.Jobs.createJob({ payload: { content } }).pipe(
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    expect(created.content).toBe(content);
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);

    // The API wrote a real file to the storage zone.
    expect(yield* storedJob(created.id)).toEqual(created);

    expect(yield* api.Jobs.getJob({ params: { id: created.id } })).toEqual(created);

    const listed = yield* api.Jobs.listJobs();
    expect(listed.map((job) => job.id)).toContain(created.id);

    yield* api.Jobs.deleteJob({ params: { id: created.id } });
    expect(yield* storedJob(created.id)).toBeUndefined();

    const missing = yield* api.Jobs.getJob({ params: { id: created.id } }).pipe(Effect.flip);
    expect(missing).toMatchObject({ _tag: "JobNotFound", id: created.id });
  }),
  { timeout: 120_000 },
);

test(
  "answers 400 for a bad payload and 404 for an unknown job",
  Effect.gen(function* () {
    const { url } = yield* stack;

    const invalid = yield* HttpClient.execute(
      HttpClientRequest.post(`${url}/jobs`).pipe(HttpClientRequest.bodyJsonUnsafe({ content: 42 })),
    ).pipe(
      Effect.filterOrFail((response) => response.status === 400),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    expect(invalid.status).toBe(400);

    const unknown = yield* HttpClient.execute(HttpClientRequest.get(`${url}/jobs/unknown-job`));
    expect(unknown.status).toBe(404);
    expect(yield* unknown.json).toEqual({ _tag: "JobNotFound", id: "unknown-job" });
  }),
  { timeout: 120_000 },
);

import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import Stack from "../alchemy.run.ts";
import { JobRpcs } from "../src/JobRpcs.ts";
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

/** The RPC transport: JSON over HTTP `POST` to the script's URL. */
const RpcProtocol = Effect.map(stack, ({ url }) => RpcClient.layerProtocolHttp({ url })).pipe(
  Layer.unwrap,
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(RpcSerialization.layerJson),
);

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
  "creates, reads and deletes a job through typed procedures",
  Effect.gen(function* () {
    const client = yield* RpcClient.make(JobRpcs);
    const content = "render the quarterly report";

    // A new `*.bunny.run` hostname takes a few seconds to serve.
    const created = yield* client
      .createJob({ content })
      .pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }));
    expect(created.content).toBe(content);
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);

    // The procedure wrote a real file to the storage zone.
    expect(yield* storedJob(created.id)).toEqual(created);

    expect(yield* client.getJob({ jobId: created.id })).toEqual(created);

    yield* client.deleteJob({ jobId: created.id });
    expect(yield* storedJob(created.id)).toBeUndefined();

    const missing = yield* client.getJob({ jobId: created.id }).pipe(Effect.flip);
    expect(missing).toMatchObject({ _tag: "JobNotFound", jobId: created.id });
  }).pipe(Effect.scoped, Effect.provide(RpcProtocol)),
  { timeout: 120_000 },
);

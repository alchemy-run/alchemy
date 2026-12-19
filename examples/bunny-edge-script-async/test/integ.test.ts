import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import Stack from "../alchemy.run.ts";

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

test(
  "the handler reads its typed environment",
  Effect.gen(function* () {
    const { url, scriptId } = yield* stack;

    // A new script answers with bunny.net's placeholder for a few seconds,
    // until its first release reaches the edge.
    const body = yield* HttpClient.get(`${url}/`).pipe(
      Effect.flatMap((response) => response.text),
      Effect.filterOrFail((body) => body.startsWith("hello")),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    expect(body).toBe("hello: PUT or GET /files/<name>");

    // Plain values are variables; the zone's password is a secret.
    const script = yield* scripting.getEdgeScript({ id: scriptId }).pipe(Effect.provide(BunnyApi));
    expect((script.EdgeScriptVariables ?? []).map((variable) => variable.Name).sort()).toEqual([
      "GREETING",
      "STORAGE_HOSTNAME",
      "STORAGE_ZONE",
    ]);
    const secrets = yield* scripting
      .listEdgeScriptSecrets({ id: scriptId })
      .pipe(Effect.provide(BunnyApi));
    expect((secrets.Secrets ?? []).map((secret) => secret.Name)).toEqual(["STORAGE_PASSWORD"]);
  }),
  { timeout: 120_000 },
);

test(
  "stores a file through the script and serves it back",
  Effect.gen(function* () {
    const { url, zoneName, region, password } = yield* stack;

    const put = yield* HttpClient.execute(
      HttpClientRequest.put(`${url}/files/notes/hello.txt`).pipe(
        HttpClientRequest.bodyText("hello from the edge"),
      ),
    ).pipe(
      Effect.filterOrFail((response) => response.status === 201),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    expect(yield* put.text).toBe("stored");

    const get = yield* HttpClient.get(`${url}/files/notes/hello.txt`);
    expect(get.status).toBe(200);
    expect(yield* get.text).toBe("hello from the edge");

    const missing = yield* HttpClient.get(`${url}/files/notes/missing.txt`);
    expect(missing.status).toBe(404);

    // The file is in the storage zone: read it with the zone's own password.
    const stored = yield* storage
      .downloadFile({ storageZoneName: zoneName, path: "notes/hello.txt" })
      .pipe(
        Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
        Effect.provide(
          Bunny.storageCredentials({ password: password as Redacted.Redacted<string>, region }),
        ),
      );
    expect(stored).toBe("hello from the edge");
  }),
  { timeout: 120_000 },
);

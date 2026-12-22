import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Surrealdb from "@alchemy.run/surrealdb";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Surrealdb.providers()),
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack));

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

test(
  "the Worker writes a note and reads it back",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const ready = yield* Test.getWhenReady(url);
    expect(ready.status).toBe(200);
    expect(yield* ready.json).toEqual({ notes: [] });

    const written = yield* HttpClient.execute(
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe({ body: "hello" })),
    );
    expect(written.status).toBe(200);
    expect(yield* written.json).toMatchObject({ notes: [{ body: "hello" }] });
  }),
  { timeout: 180_000 },
);

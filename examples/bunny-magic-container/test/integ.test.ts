import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Test from "@alchemy.run/test/Bun";
import * as containers from "@distilled.cloud/bunny/containers";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

// Out-of-band calls to the bunny.net API use the credentials the deploy uses.
const BunnyApi = Layer.mergeAll(Bunny.BunnyAuth, Bunny.fromAuthProvider(), FetchHttpClient.layer);

const stack = beforeAll(deploy(Stack), { timeout: 600_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const outputs = yield* stack;
    yield* destroy(Stack);
    if (outputs === undefined) return;
    const status = yield* containers.getApplication({ appId: outputs.applicationId }).pipe(
      Effect.as("found"),
      Effect.catchTag(["ApplicationNotFound", "NotFound"], () => Effect.succeed("gone")),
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
  "the container answers through its CDN endpoint",
  Effect.gen(function* () {
    const { url, applicationId } = yield* stack;
    expect(url).toMatch(/^https:\/\/[a-z0-9-]+\.[a-z0-9.-]+$/);

    // A new endpoint takes a few seconds to route to the container.
    const body = yield* HttpClient.get(`${url}/`).pipe(
      Effect.filterOrFail((response) => response.status === 200),
      Effect.flatMap((response) => response.text),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 20 }),
    );
    expect(body).toContain("Name: alchemy");

    const app = yield* containers
      .getApplication({ appId: applicationId })
      .pipe(Effect.provide(BunnyApi));
    expect(
      app.containerTemplates.map(
        (template) => `${template.imageNamespace}/${template.imageName}:${template.imageTag}`,
      ),
    ).toEqual(["traefik/whoami:v1.10"]);
  }),
  { timeout: 180_000 },
);

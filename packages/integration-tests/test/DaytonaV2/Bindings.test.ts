import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import ExistingKeyHost from "./fixtures/bindings/existingKeyHost.ts";
import BindingsHost from "./fixtures/bindings/host.ts";
import { Target } from "./fixtures/bindings/resources.ts";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const getJson = (url: string) =>
  Effect.gen(function* () {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    return (yield* client.get(url).pipe(
      Effect.flatMap((r) => r.json),
      // A fresh preview URL can take a few seconds to start serving.
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }),
    )) as Record<string, unknown>;
  });

// Each binding mints a least-privilege ProjectApiKey at deploy, which needs a
// user session (DAYTONA_JWT_TOKEN + DAYTONA_PROJECT_ID).
test.provider.skipIf(!process.env.DAYTONA_JWT_TOKEN)(
  "a deployed host uses CreateSecret, CreateSandbox, ConnectSandbox, CreateImage, CreateSnapshot, ReadUsage and ReadOrganization",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { host, target } = yield* stack.deploy(
        Effect.gen(function* () {
          const target = yield* Target;
          const host = yield* BindingsHost;
          return { host, target };
        }),
      );
      expect(host.url).toBeTypeOf("string");

      expect(yield* getJson(`${host.url}/secret`)).toEqual({
        stored: "ALCHEMY_FX_PROBE",
        domains: ["example.com"],
        gone: true,
      });
      expect(yield* getJson(`${host.url}/sandbox`)).toEqual({
        name: "alchemy-fx-probe",
        stdout: "created",
      });
      expect(yield* getJson(`${host.url}/connect`)).toEqual({ stdout: "connected" });
      expect(yield* getJson(`${host.url}/image`)).toEqual({ name: "alchemy-fx-image", gone: true });
      expect(yield* getJson(`${host.url}/snapshot`)).toEqual({
        name: "alchemy-fx-snap",
        source: true,
      });
      const usage = yield* getJson(`${host.url}/usage`);
      expect(usage.projectId).toBeTypeOf("string");
      expect(usage.hasLimits).toBe(true);
      expect((yield* getJson(`${host.url}/org`)).roles).toContain("admin");
      expect(target.sandboxId).toBeTypeOf("string");

      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

// With an existing key nothing is minted, so an API key deploys it.
test.provider.skipIf(!process.env.DAYTONA_V2_API_KEY)(
  "CreateSandbox with an existing apiKey deploys and runs without a user session",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const host = yield* stack.deploy(ExistingKeyHost);
      expect(yield* getJson(`${host.url}/sandbox`)).toEqual({
        name: "alchemy-fx-existing-key",
        stdout: "created",
      });

      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

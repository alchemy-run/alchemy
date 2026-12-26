import * as Railway from "@alchemy.run/railway";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { expectedBound, expectedEnv, getJson } from "../EnvValues.ts";
import EnvValuesApi from "./fixtures/env-values.ts";
import { withSuitePartition } from "./fixtures/suite-env.ts";
import { railwayApi } from "./limit.ts";
import { filePartition } from "./suiteProject.ts";

const railwayProviders = Railway.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: railwayApi,
  providers: railwayProviders,
});
const { sharedPartition } = filePartition(railwayProviders, "RailwayEnvPartition");

const Stack = Alchemy.Stack(
  "RailwayEnvValuesFixture",
  { providers: railwayProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* EnvValuesApi;
    return { url: api.url.as<string>() };
  }).pipe(withSuitePartition(sharedPartition)),
);

describe("Railway.Env", () => {
  const stack = beforeAll(deploy(Stack), { timeout: 240_000 });
  afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 120_000 });

  test(
    "Railway.Service deploys env values and bound Outputs as the process reads them",
    Effect.gen(function* () {
      const { url } = yield* stack;
      expect(yield* getJson(url)).toEqual({ env: expectedEnv, bound: expectedBound });
    }),
    { tags: ["provider:railway", "provider:railway:service", "live"], timeout: 90_000 },
  );
});

import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { RandomProvider } from "alchemy/Random";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  expectBoundSecretStoredRedacted,
  expectedBound,
  expectedEnv,
  getJson,
} from "../EnvValues.ts";
import EnvService from "./fixtures/env-service.ts";
import { ensureDockerSwarm, publishedUrl } from "./Runtime.ts";

const { test } = Test.make({
  // The fixture binds Outputs of a Random, so the bound values have an upstream resource.
  providers: Layer.mergeAll(Docker.providers(), RandomProvider()),
  state: inMemoryState(),
});

test.provider(
  "Service deploys env values and bound Outputs as the process reads them",
  (stack) =>
    Effect.gen(function* () {
      yield* ensureDockerSwarm;
      yield* stack.destroy();
      const service = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* EnvService;
        }),
      );
      yield* expectBoundSecretStoredRedacted(stack, "DockerEnvService");
      const body = yield* getJson(publishedUrl(service.ports)).pipe(
        Effect.ensuring(stack.destroy().pipe(Effect.ignore)),
      );
      expect(body).toEqual({ env: expectedEnv, bound: expectedBound });
    }),
  { tags: ["provider:docker", "provider:docker:service", "local"], timeout: 300_000 },
);

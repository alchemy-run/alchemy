import {
  builderPatch,
  serviceBuilder,
  validateServiceBuilder,
} from "@alchemy.run/railway/ServiceBuilder";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

describe(
  "Railway service builder",
  { tags: ["unit", "provider:railway", "provider:railway:service", "local"] },
  () => {
    it.effect("reads build.builder for the one service", () =>
      Effect.gen(function* () {
        const config = {
          services: {
            api: { build: { builder: "DOCKERFILE" } },
            worker: { build: { builder: "RAILPACK" } },
          },
        };

        expect(yield* serviceBuilder(config, "api")).toEqual(Option.some("DOCKERFILE"));
        expect(yield* serviceBuilder(config, "worker")).toEqual(Option.some("RAILPACK"));
      }),
    );

    it.effect("reports none when Railway has not stored a value", () =>
      Effect.gen(function* () {
        for (const config of [
          null,
          undefined,
          {},
          { services: null },
          { services: {} },
          { services: { api: null } },
          { services: { api: {} } },
          { services: { api: { build: null } } },
          { services: { api: { build: {} } } },
          { services: { api: { build: { builder: null } } } },
        ]) {
          expect(yield* serviceBuilder(config, "api")).toEqual(Option.none());
        }
      }),
    );

    it.effect("ignores malformed sibling services in the same environment", () =>
      Effect.gen(function* () {
        const config = {
          services: {
            api: { build: { builder: "DOCKERFILE" } },
            other: { build: { builder: 42 } },
          },
        };
        expect(yield* serviceBuilder(config, "api")).toEqual(Option.some("DOCKERFILE"));
      }),
    );

    it.effect("fails on a config whose shape Railway changed", () =>
      Effect.gen(function* () {
        const error = yield* serviceBuilder(
          { services: { api: { build: { builder: 42 } } } },
          "api",
        ).pipe(Effect.flip);
        expect(error._tag).toEqual("SchemaError");
      }),
    );

    it.effect("refuses a non-DOCKERFILE builder beside a Dockerfile path", () =>
      Effect.gen(function* () {
        for (const ok of [
          { builder: undefined, dockerfilePath: "Dockerfile", context: true },
          { builder: "DOCKERFILE" as const, dockerfilePath: "apps/api/Dockerfile", context: false },
          { builder: "DOCKERFILE" as const, dockerfilePath: undefined, context: true },
          { builder: "RAILPACK" as const, dockerfilePath: undefined, context: false },
        ]) {
          yield* validateServiceBuilder(ok);
        }
        for (const bad of [
          { builder: "RAILPACK" as const, dockerfilePath: "Dockerfile", context: false },
          { builder: "NIXPACKS" as const, dockerfilePath: undefined, context: true },
        ]) {
          const error = yield* validateServiceBuilder(bad).pipe(Effect.flip);
          expect(error._tag).toEqual("Railway.ServiceBuilderConflict");
        }
      }),
    );

    it("writes only when the observed value differs and pairs dockerfilePath", () => {
      expect(builderPatch("DOCKERFILE", Option.none())).toEqual(
        Option.some({ builder: "DOCKERFILE", dockerfilePath: "Dockerfile" }),
      );
      expect(builderPatch("DOCKERFILE", Option.some("RAILPACK"))).toEqual(
        Option.some({ builder: "DOCKERFILE", dockerfilePath: "Dockerfile" }),
      );
      expect(
        builderPatch("DOCKERFILE", Option.some("RAILPACK"), {
          dockerfilePath: "apps/api/Dockerfile",
        }),
      ).toEqual(Option.some({ builder: "DOCKERFILE", dockerfilePath: "apps/api/Dockerfile" }));
      expect(
        builderPatch("DOCKERFILE", Option.some("RAILPACK"), {
          observedDockerfilePath: "custom/Dockerfile",
        }),
      ).toEqual(Option.some({ builder: "DOCKERFILE", dockerfilePath: "custom/Dockerfile" }));
      expect(builderPatch("RAILPACK", Option.some("DOCKERFILE"))).toEqual(
        Option.some({ builder: "RAILPACK", dockerfilePath: null }),
      );
      expect(builderPatch("NIXPACKS", Option.some("RAILPACK"))).toEqual(
        Option.some({ builder: "NIXPACKS" }),
      );
      expect(builderPatch("DOCKERFILE", Option.some("DOCKERFILE"))).toEqual(Option.none());
      expect(builderPatch("RAILPACK", Option.some("RAILPACK"))).toEqual(Option.none());
      expect(builderPatch("RAILPACK", Option.none())).toEqual(Option.some({ builder: "RAILPACK" }));
    });
  },
);

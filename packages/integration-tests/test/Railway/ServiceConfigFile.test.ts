import { configFileChange, serviceConfigFile } from "@alchemy.run/railway/ServiceConfigFile";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

describe(
  "Railway service configFile",
  { tags: ["unit", "provider:railway", "provider:railway:service", "local"] },
  () => {
    it.effect("reads configFile for the one service", () =>
      Effect.gen(function* () {
        const config = {
          services: {
            api: { configFile: "apps/api/railway.json" },
            worker: { configFile: "" },
          },
        };

        expect(yield* serviceConfigFile(config, "api")).toEqual(
          Option.some("apps/api/railway.json"),
        );
        expect(yield* serviceConfigFile(config, "worker")).toEqual(Option.some(""));
      }),
    );

    it.effect("reports none when Railway has no configFile linked", () =>
      Effect.gen(function* () {
        for (const config of [
          null,
          undefined,
          {},
          { services: null },
          { services: {} },
          { services: { api: null } },
          { services: { api: {} } },
          { services: { api: { configFile: null } } },
        ]) {
          expect(yield* serviceConfigFile(config, "api")).toEqual(Option.none());
        }
      }),
    );

    it.effect("ignores malformed sibling services in the same environment", () =>
      Effect.gen(function* () {
        const config = {
          services: {
            api: { configFile: "railway.json" },
            other: { configFile: 123 },
          },
        };
        expect(yield* serviceConfigFile(config, "api")).toEqual(Option.some("railway.json"));
      }),
    );

    it.effect("fails on a config whose shape Railway changed", () =>
      Effect.gen(function* () {
        const error = yield* serviceConfigFile(
          { services: { api: { configFile: 123 } } },
          "api",
        ).pipe(Effect.flip);
        expect(error._tag).toEqual("SchemaError");
      }),
    );

    it("writes only when the observed value differs", () => {
      expect(configFileChange(null, Option.none())).toEqual(Option.none());
      expect(configFileChange(null, Option.some("railway.json"))).toEqual(
        Option.some({ configFile: null }),
      );
      expect(configFileChange(null, Option.some(""))).toEqual(Option.some({ configFile: null }));
      expect(configFileChange("railway.json", Option.some("railway.json"))).toEqual(Option.none());
      expect(configFileChange("railway.json", Option.none())).toEqual(
        Option.some({ configFile: "railway.json" }),
      );
      expect(configFileChange("apps/api/railway.toml", Option.some("railway.json"))).toEqual(
        Option.some({ configFile: "apps/api/railway.toml" }),
      );
    });
  },
);

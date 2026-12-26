import { createRequire } from "node:module";
import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import pg from "pg";

/**
 * Effect-native Cloud Function that ships `pg` unbundled through
 * `build.install`: the buildpack installs it from the archive's
 * `package.json`. `fetch` reports where `pg` resolves, its version, and
 * whether the import stayed out of the bundle.
 * Deployed from {@link ../EffectNative.test.ts}.
 */
export default class InstallFunction extends GCP.CloudFunctions.Function<InstallFunction>()(
  "InstallFunction",
  { main: import.meta.url, location: "us-central1", build: { install: ["pg"] } },
  Effect.gen(function* () {
    return {
      fetch: Effect.gen(function* () {
        const installed = yield* Effect.sync(() => {
          const require = createRequire(import.meta.url);
          return {
            resolved: require.resolve("pg"),
            version: (require("pg/package.json") as { version: string }).version,
            // pg's ESM default export is its CJS `module.exports`, so the
            // two are one object only when the import stayed external.
            external: pg === require("pg"),
          };
        });
        return yield* HttpServerResponse.json({ ...installed, client: typeof pg.Client });
      }),
    };
  }),
) {}

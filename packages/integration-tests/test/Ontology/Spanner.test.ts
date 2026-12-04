import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import SpannerLake from "./fixtures/spanner-function.ts";
import { failuresOf, json } from "./relational.ts";

const { test } = Test.make({ providers: GCP.providers() });

// An instance bills by the hour while it stands, and each case changes the schema.
test.provider.skipIf(!!process.env.FAST)(
  "Cloud Spanner answers the store cases as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const host = yield* SpannerLake;
          return { uri: host.uri };
        }),
      );
      const url = deployed.uri!.replace(/\/+$/, "");

      const failed = yield* failuresOf(url, "/case");
      const events = (yield* json(`${url}/events`)) as { readonly failed?: string };
      expect(events.failed).toBeUndefined();

      // Spanner has no recursive query, and says so of the one case that needs it.
      expect(failed.map((failure) => failure.split(":")[0])).toEqual([
        "symmetric and transitive properties imply their pairs",
      ]);
      expect(failed.join("\n")).toContain(
        "the transitive property DuplicateOf, which Spanner cannot close",
      );

      yield* stack.destroy();
    }),
  {
    tags: ["provider:gcp", "provider:gcp:spanner", "provider:gcp:run", "live"],
    timeout: 2_400_000,
  },
);

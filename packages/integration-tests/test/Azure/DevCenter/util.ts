import * as Azure from "@alchemy.run/azure";
import type { Limit } from "@alchemy.run/test";
import type { AzureOpError } from "@distilled.cloud/azure";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

export const logLevel = Effect.provideService(
  MinimumLogLevel,
  process.env.DEBUG ? "Debug" : "Info",
);

export const tags = ["provider:azure", "provider:azure:devcenter", "live"];

export const subscription = Effect.map(Azure.AzureEnvironment.current, (env) => env.subscriptionId);

/** Poll an out-of-band GET until it reports a typed not-found. */
export const waitGone = <A, R>(get: Effect.Effect<A, AzureOpError, R>) =>
  get.pipe(
    Effect.as("found" as const),
    Effect.catchTag(["ResourceNotFound", "ResourceGroupNotFound", "NotFound"], () =>
      Effect.succeed("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("5 seconds"),
      until: (status) => status === "gone",
      times: 24,
    }),
  );

/**
 * Held by every lifecycle test that creates a dev center, across files. A
 * subscription may hold 5 dev centers per region (`devCenters` usage), and a
 * create-first replacement briefly holds two; past it, creates fail with
 * "devcenters cannot be created in the eastus region at this time, because
 * the resource quota has been exceeded". Two holders (four at a replacement)
 * plus the bindings suite's one stay within the five.
 */
export const devCenters: Limit = { label: "azure-devcenters", permits: 2 };

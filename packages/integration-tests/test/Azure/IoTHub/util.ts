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

export const tags = ["provider:azure", "provider:azure:iothub", "live"];

export const subscription = Effect.map(Azure.AzureEnvironment.current, (env) => env.subscriptionId);

/**
 * Tests use the free `F1` tier, which Azure limits to one hub per
 * subscription: the IoT Hub test files take turns.
 */
export const freeHubLimit: Limit = { label: "azure-iothub-free", permits: 1 };

/** Marks a test body that needs the slot (suites pass {@link freeHubLimit} to `Test.make`). */
export const withFreeHub = <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => self;

/** Poll an out-of-band GET until it reports a typed not-found. */
export const waitGone = <A, R>(get: Effect.Effect<A, AzureOpError, R>) =>
  get.pipe(
    Effect.as("found" as const),
    Effect.catchTag(["ResourceNotFound", "ResourceGroupNotFound", "NotFound"], () =>
      Effect.succeed("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("10 seconds"),
      until: (status) => status === "gone",
      times: 30,
    }),
  );

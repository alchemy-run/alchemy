import * as Braintrust from "@alchemy.run/braintrust";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

// Test.make owns a scope that the runner closes after each file.
export const makeTest = (): ReturnType<typeof Test.make>["test"] =>
  Test.make({ providers: Braintrust.providers() }).test;

export const logLevel = Effect.provideService(
  MinimumLogLevel,
  process.env.DEBUG ? "Debug" : "Info",
);

export const testName = (prefix: string, stage: string) =>
  `alchemy-test-${prefix}-${stage}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");

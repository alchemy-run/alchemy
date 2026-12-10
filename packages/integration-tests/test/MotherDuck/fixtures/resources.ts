import * as MotherDuck from "@alchemy.run/motherduck";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";

/**
 * Username of the service account the bindings suite runs as. `yield* Stage`
 * resolves the same at deploy time and inside the deployed Worker.
 */
export const bindingUsername = (stage: string) =>
  `alchemy_${stage.toLowerCase().replace(/[^a-z0-9]/g, "_")}_binding`;

/** Declared in a stack deployed as the service account, which then owns it. */
export const BindingDb = MotherDuck.Database("BindingDb", {
  // Relative to where the deploy runs: packages/integration-tests.
  migrations: "test/MotherDuck/fixtures/migrations",
});

export const ReaderToken = Effect.gen(function* () {
  return yield* MotherDuck.AccessToken("ReaderToken", {
    serviceAccount: bindingUsername(yield* Stage),
    tokenType: "read_scaling",
  });
});

export const WriterToken = Effect.gen(function* () {
  return yield* MotherDuck.AccessToken("WriterToken", {
    serviceAccount: bindingUsername(yield* Stage),
  });
});

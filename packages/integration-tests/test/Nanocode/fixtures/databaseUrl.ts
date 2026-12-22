import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/** The database `Postgres.test.ts` selected for this fixture's process. */
export const databaseUrl = await Effect.runPromise(
  Effect.gen(function* () {
    return Redacted.value(yield* Config.Redacted("NANOCODE_POSTGRES_URL"));
  }),
);

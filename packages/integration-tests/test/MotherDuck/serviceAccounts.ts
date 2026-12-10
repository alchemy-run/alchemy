import * as SDK from "@distilled.cloud/motherduck";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** The organization's user with this username, if any. */
export const findUser = (username: string) =>
  SDK.listUsers.items({ limit: 100 }).pipe(
    Stream.filter((user) => user.username.toLowerCase() === username.toLowerCase()),
    Stream.runCollect,
    Effect.map((users) => Array.from(users).at(0)),
  );

/**
 * Service accounts of one test. `username` is required and Alchemy never
 * deletes a service account, so a test names its accounts deterministically
 * from the stage and deletes them itself.
 *
 * This is the ONLY place the suite calls `deleteUser`, and deleting an
 * account deletes its data. `remove` refuses any username this test did not
 * compute through `claim`, any that does not carry the stage, and any that
 * does not start with `alchemy_`.
 *
 * `claim` also deletes an account already holding the claimed username. That
 * is the one exception to "never delete a leaked resource from a test": the
 * provider can never delete this kind, so an account left by a killed run
 * would otherwise fail the suite with `OwnedBySomeoneElse` forever. Accounts
 * still present when the test ends, pass or fail, are removed by a finalizer.
 */
export const testAccounts = Effect.gen(function* () {
  const stage = (yield* Stage).toLowerCase().replace(/[^a-z0-9]/g, "_");
  const claimed = new Set<string>();

  const remove = (username: string) =>
    Effect.gen(function* () {
      if (!claimed.has(username) || !username.includes(stage) || !username.startsWith("alchemy_")) {
        return yield* Effect.die(
          new Error(`refusing to delete MotherDuck user ${username}: not created by this test`),
        );
      }
      yield* SDK.deleteUser({ username }).pipe(Effect.catchTag("NotFound", () => Effect.void));
    });

  yield* Effect.addFinalizer(() =>
    Effect.forEach([...claimed], remove, { discard: true }).pipe(Effect.ignore),
  );

  return {
    stage,
    /**
     * The username of this test's account `name`, free to create. `name`
     * must be unique across the MotherDuck suites, which share a stage.
     */
    claim: (name: string) =>
      Effect.gen(function* () {
        const username = `alchemy_${stage}_${name}`;
        claimed.add(username);
        if (yield* findUser(username)) yield* remove(username);
        return username;
      }),
    remove,
  };
});

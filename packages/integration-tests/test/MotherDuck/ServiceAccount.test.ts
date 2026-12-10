import * as MotherDuck from "@alchemy.run/motherduck";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SDK from "@distilled.cloud/motherduck";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { findUser, testAccounts } from "./serviceAccounts.ts";

const { test } = Test.make({ providers: MotherDuck.providers() });

const tags = ["provider:motherduck", "provider:motherduck:serviceaccount", "live"];

test.provider(
  "a service account is created, has its Ducklings configured, and survives destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const accounts = yield* testAccounts;
      const username = yield* accounts.claim("sa_ducklings");

      const program = (duckling?: MotherDuck.DucklingProps) =>
        MotherDuck.ServiceAccount("Account", { username, duckling });

      const account = yield* stack.deploy(program());
      expect(account.username).toBe(username);
      const user = yield* findUser(account.username);
      expect(user?.id).toBe(account.id);
      expect(user?.is_service_account).toBe(true);

      // Unchanged props plan no change.
      expect((yield* stack.plan(program())).resources.Account?.action).toBe("noop");

      // Declared Duckling settings are applied.
      const sized = {
        readWrite: { instanceSize: "pulse" },
        readScaling: { instanceSize: "pulse", flockSize: 2 },
      } satisfies MotherDuck.DucklingProps;
      const configured = yield* stack.deploy(program(sized));
      expect(configured.id).toBe(account.id);
      expect(configured.duckling.readWrite.instanceSize).toBe("pulse");
      const observed = yield* SDK.getDucklingConfig({ username: account.username });
      expect(observed.read_write.instance_size).toBe("pulse");
      expect(observed.read_scaling.instance_size).toBe("pulse");
      expect(observed.read_scaling.flock_size).toBe(2);
      expect((yield* stack.plan(program(sized))).resources.Account?.action).toBe("noop");

      // A setting left out keeps its value.
      yield* stack.deploy(program({ readScaling: { flockSize: 3 } }));
      const partial = yield* SDK.getDucklingConfig({ username: account.username });
      expect(partial.read_write.instance_size).toBe("pulse");
      expect(partial.read_scaling.instance_size).toBe("pulse");
      expect(partial.read_scaling.flock_size).toBe(3);

      // Destroy forgets the account and never deletes it.
      yield* stack.destroy();
      expect((yield* findUser(account.username))?.id).toBe(account.id);

      yield* accounts.remove(account.username);
      expect(yield* findUser(account.username)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "RemovalPolicy.destroy() does not delete a service account",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const accounts = yield* testAccounts;
      const username = yield* accounts.claim("sa_removal");

      const account = yield* stack.deploy(
        MotherDuck.ServiceAccount("Account", { username }).pipe(RemovalPolicy.destroy()),
      );
      yield* stack.destroy();
      expect((yield* findUser(account.username))?.id).toBe(account.id);

      yield* accounts.remove(account.username);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an account left by a destroy is adopted, and renaming it leaves the old account",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const accounts = yield* testAccounts;
      const username = yield* accounts.claim("sa_adopted");
      const renamed = yield* accounts.claim("sa_renamed");

      const program = (name: string, allow: boolean) =>
        MotherDuck.ServiceAccount("Account", { username: name }).pipe(adopt(allow));

      const first = yield* stack.deploy(program(username, false));
      expect(first.username).toBe(username);
      yield* stack.destroy();

      // The account outlived the destroy; nothing marks it as ours.
      const refused = yield* stack.deploy(program(username, false)).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(program(username, true));
      expect(adopted.id).toBe(first.id);

      // A new username is a new account; the old one stays.
      const replaced = yield* stack.deploy(program(renamed, false));
      expect(replaced.username).toBe(renamed);
      expect(replaced.id).not.toBe(first.id);
      expect((yield* findUser(username))?.id).toBe(first.id);

      yield* stack.destroy();
      yield* accounts.remove(username);
      yield* accounts.remove(renamed);
      expect(yield* findUser(username)).toBeUndefined();
      expect(yield* findUser(renamed)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an invalid username fails with InvalidServiceAccount",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const failure = yield* stack
        .deploy(MotherDuck.ServiceAccount("Account", { username: "1-alchemy-invalid" }))
        .pipe(
          Effect.as(undefined),
          Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
        );
      expect(failure).toContain("InvalidServiceAccount");
      expect(yield* findUser("1-alchemy-invalid")).toBeUndefined();

      yield* stack.destroy();
    }),
  { tags, timeout: 60_000 },
);

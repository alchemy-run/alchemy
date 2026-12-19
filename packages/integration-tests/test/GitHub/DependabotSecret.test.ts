import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Actions from "@distilled.cloud/github/actions";
import * as Dependabot from "@distilled.cloud/github/dependabot";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Deploying a secret needs an owner + repository the token can write to —
// the dedicated test org (never a real one). Set GITHUB_TEST_OWNER="" to
// skip.
const owner = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repository = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";

// Secret names are unique per repository, so derive them from the stage to
// keep concurrent users and worktrees apart. GitHub upper-cases names and
// allows only `[A-Z0-9_]`.
const secretName = (stage: string, suffix: string) =>
  `ALCHEMY_DEPENDABOT_${stage}_${suffix}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_");

const dependabotSecretUpdatedAt = (name: string) =>
  gh(Dependabot.getRepoSecret({ owner, repo: repository, secret_name: name })).pipe(
    Effect.map((secret) => secret.updated_at),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const actionsSecretExists = (name: string) =>
  gh(Actions.getRepoSecret({ owner, repo: repository, secret_name: name })).pipe(
    Effect.as(true),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

const deploySecret = (name: string, value: string) =>
  Effect.gen(function* () {
    // `Repository` defaults to `retain`: ensure the host repo exists (another
    // suite may have deleted/recreated it mid-run) without ever deleting it
    // on destroy.
    yield* GitHub.Repository("Repo", {
      owner,
      name: repository,
      description: "alchemy-effect secret test host",
      visibility: "private",
      autoInit: true,
    });
    return yield* GitHub.DependabotSecret("DependabotSecret", {
      owner,
      repository,
      name,
      value: Redacted.make(value),
    });
  });

test.provider.skipIf(!owner)(
  "DependabotSecret stores, updates and renames a Dependabot secret, and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const first = secretName(stack.stage, "A");
      const renamed = secretName(stack.stage, "B");

      yield* stack.destroy();

      // Create: the value lands in the Dependabot store, not the Actions store.
      const created = yield* stack.deploy(deploySecret(first, "hunter2"));
      expect(created.updatedAt).toEqual(yield* dependabotSecretUpdatedAt(first));
      expect(yield* actionsSecretExists(first)).toBe(false);

      // GitHub reports `updated_at` to the second.
      yield* Effect.sleep("1100 millis");

      // Update: a new value is re-sealed and uploaded in place.
      const updated = yield* stack.deploy(deploySecret(first, "hunter3"));
      expect(updated.updatedAt).not.toEqual(created.updatedAt);
      expect(updated.updatedAt).toEqual(yield* dependabotSecretUpdatedAt(first));

      // Rename: replaces the secret and removes the old one.
      const replaced = yield* stack.deploy(deploySecret(renamed, "hunter3"));
      expect(replaced.updatedAt).toEqual(yield* dependabotSecretUpdatedAt(renamed));
      expect(yield* dependabotSecretUpdatedAt(first)).toBeUndefined();

      yield* stack.destroy();

      expect(yield* dependabotSecretUpdatedAt(renamed)).toBeUndefined();
    }).pipe(logLevel),
  {
    tags: [
      "provider:github",
      "provider:github:repository",
      "provider:github:dependabot-secret",
      "live",
    ],
    timeout: 120_000,
  },
);

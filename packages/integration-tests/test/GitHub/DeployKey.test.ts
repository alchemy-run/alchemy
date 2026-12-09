import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Repos from "@distilled.cloud/github/repos";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

// Set GITHUB_TEST_OWNER="" to skip.
const owner = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repository = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";
const repo = { owner, repo: repository };

// Generated once with `ssh-keygen -t ed25519`; only the public halves are
// kept. GitHub stores a key without its comment.
const KEY_A =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFIq+Odt+rU7lgd4pRO+BjvzHnUBN/qQ++Mu+mfsiUC9 alchemy-deploy-key-test-a";
const KEY_B =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBNhS6U5oClJ6Tl8hzxhKQpzy3unEVwCUbXFUXR97C3+ alchemy-deploy-key-test-b";
const stored = (key: string) => key.split(" ").slice(0, 2).join(" ");

const getKey = (keyId: number) =>
  gh(Repos.getDeployKey({ ...repo, key_id: keyId })).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const keysMatching = (key: string) =>
  gh(Stream.runCollect(Repos.listDeployKeys.items({ ...repo, per_page: 100 }))).pipe(
    Effect.map((keys) => keys.filter((k) => k.key === stored(key))),
  );

const deployKey = (props: { title: string; key: string; readOnly?: boolean }) =>
  Effect.gen(function* () {
    // `Repository` defaults to `retain`: ensure the shared host repo exists
    // without ever deleting it on destroy.
    yield* GitHub.Repository("Repo", {
      owner,
      name: repository,
      description: "alchemy-effect secret test host",
      visibility: "private",
      autoInit: true,
    });
    return yield* GitHub.DeployKey("DeployKey", { owner, repository, ...props });
  });

test.provider.skipIf(!owner)(
  "DeployKey adds a key, adopts an interrupted create, replaces on change, and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const title = `alchemy ${stack.stage} deploy key`;
      yield* stack.destroy();

      // An earlier create added the key but its state was lost: the key is
      // found by its content and adopted instead of failing as "in use".
      const orphan = yield* gh(
        Repos.createDeployKey({ ...repo, title, key: KEY_A, read_only: true }),
      ).pipe(Effect.catchTag("DeployKeyAlreadyInUse", () => Effect.undefined));
      const created = yield* stack.deploy(deployKey({ title, key: KEY_A }));
      if (orphan !== undefined) expect(created.keyId).toBe(orphan.id);
      expect(created.readOnly).toBe(true);
      expect(created.key).toBe(stored(KEY_A));
      expect(created.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
      const observed = yield* getKey(created.keyId);
      expect(observed?.title).toBe(title);
      expect(observed?.read_only).toBe(true);
      expect(yield* keysMatching(KEY_A)).toHaveLength(1);

      // Redeploying unchanged keeps the same key.
      const same = yield* stack.deploy(deployKey({ title, key: KEY_A }));
      expect(same.keyId).toBe(created.keyId);

      // A new title replaces the key (the same public key is removed first).
      const retitled = yield* stack.deploy(deployKey({ title: `${title} renamed`, key: KEY_A }));
      expect(retitled.keyId).not.toBe(created.keyId);
      expect(yield* getKey(created.keyId)).toBeUndefined();
      expect((yield* getKey(retitled.keyId))?.title).toBe(`${title} renamed`);
      expect(yield* keysMatching(KEY_A)).toHaveLength(1);

      // A new key with write access replaces it too.
      const rekeyed = yield* stack.deploy(
        deployKey({ title: `${title} renamed`, key: KEY_B, readOnly: false }),
      );
      expect(rekeyed.key).toBe(stored(KEY_B));
      expect(yield* getKey(retitled.keyId)).toBeUndefined();
      expect((yield* getKey(rekeyed.keyId))?.read_only).toBe(false);

      yield* stack.destroy();

      expect(yield* getKey(rekeyed.keyId)).toBeUndefined();
      expect(yield* keysMatching(KEY_A)).toHaveLength(0);
      expect(yield* keysMatching(KEY_B)).toHaveLength(0);
    }),
  {
    tags: ["provider:github", "provider:github:repository", "provider:github:deploy-key", "live"],
    timeout: 120_000,
  },
);

import * as crypto from "node:crypto";
import * as GitHub from "@alchemy.run/github";
import { Credentials } from "@alchemy.run/github/Credentials";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Repos from "@distilled.cloud/github/repos";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

// Set GITHUB_TEST_OWNER="" to skip.
const owner = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repository = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";
const repo = { owner, repo: repository };

// A public key may be used only once across GitHub, so each stage gets its
// own: an ed25519 key whose seed is derived from the stage and the test
// token, the same on every run. Mixing in the token keeps the private half
// underivable from public information; only the public half is used.
const stageKey = (stage: string, label: string) =>
  Effect.gen(function* () {
    const credentials = yield* gh(
      Effect.gen(function* () {
        return yield* yield* Credentials;
      }),
    );
    return yield* Effect.sync(() =>
      ed25519PublicKey(stage, label, Redacted.value(credentials.token)),
    );
  });

const ed25519PublicKey = (stage: string, label: string, secret: string) => {
  const seed = crypto
    .createHmac("sha256", secret)
    .update(`alchemy-deploy-key:${stage}:${label}`)
    .digest();
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const privateKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const raw = crypto
    .createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  const field = (bytes: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return Buffer.concat([length, bytes]);
  };
  const blob = Buffer.concat([field(Buffer.from("ssh-ed25519")), field(raw)]);
  return `ssh-ed25519 ${blob.toString("base64")} alchemy-deploy-key-${label}`;
};
const stored = (key: string) => key.split(" ").slice(0, 2).join(" ");

const getKey = (keyId: number) =>
  gh(Repos.getDeployKey({ ...repo, key_id: keyId })).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const keysMatching = (key: string) =>
  gh(Stream.runCollect(Repos.listDeployKeys.items({ ...repo, per_page: 100 }))).pipe(
    Effect.map((keys) => keys.filter((k) => k.key === stored(key))),
  );

const deployKey = (props: { title: string; key: string; readOnly?: boolean }, adopted = false) =>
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
    return yield* GitHub.DeployKey("DeployKey", { owner, repository, ...props }).pipe(
      adopt(adopted),
    );
  });

test.provider.skipIf(!owner)(
  "DeployKey adds a key, adopts an interrupted create, replaces on change, and removes it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const title = `alchemy ${stack.stage} deploy key`;
      const KEY_A = yield* stageKey(stack.stage, "a");
      const KEY_B = yield* stageKey(stack.stage, "b");
      yield* stack.destroy();

      // An earlier create added the key but its state was lost: the key is
      // found by its content and, with `--adopt`, taken over instead of
      // failing as "in use".
      const orphan = yield* gh(
        Repos.createDeployKey({ ...repo, title, key: KEY_A, read_only: true }),
      ).pipe(Effect.catchTag("DeployKeyAlreadyInUse", () => Effect.undefined));
      const created = yield* stack.deploy(deployKey({ title, key: KEY_A }, true));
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

      // A new title updates in place: the key is removed and added again.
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

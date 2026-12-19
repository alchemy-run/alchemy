import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  getJsonUntil,
  parentScript,
  releaseParent,
  sha256Hex,
  stageName,
  tags,
} from "./fixtures/support.ts";

const { test } = Test.make({ providers: Bunny.providers() });

interface ParentBody {
  tokenDigest: string | null;
}

const secretsOf = (id: number) =>
  scripting
    .listEdgeScriptSecrets({ id })
    .pipe(
      Effect.map((response) =>
        (response.Secrets ?? []).map((secret) => ({ id: secret.Id, name: secret.Name })),
      ),
    );

const token = (scriptId: number, name: string, value: string) =>
  Bunny.Scripting.Secret("Token", { scriptId, name, value: Redacted.make(value) });

test.provider(
  "set, update, replace and delete a secret on a script the stack doesn't manage",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const parent = yield* parentScript(stageName(stack.stage, "secret-parent"));
      const digestOne = yield* sha256Hex("value-one");
      const digestTwo = yield* sha256Hex("value-two");

      const created = yield* stack.deploy(token(parent.scriptId, "TOKEN", "value-one"));
      expect(created.secretId).toEqual(expect.any(Number));
      expect(created).toMatchObject({
        scriptId: parent.scriptId,
        name: "TOKEN",
        valueHash: digestOne,
      });
      expect(yield* secretsOf(parent.scriptId)).toEqual([{ id: created.secretId, name: "TOKEN" }]);
      // The script sees the value that was written.
      yield* releaseParent(parent);
      yield* getJsonUntil<ParentBody>(
        `${parent.url}/?step=1`,
        (body) => body.tokenDigest === digestOne,
      );

      // An unchanged redeploy plans nothing: the hash matches.
      const plan = yield* stack.plan(token(parent.scriptId, "TOKEN", "value-one"));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // A new value is written in place.
      const updated = yield* stack.deploy(token(parent.scriptId, "TOKEN", "value-two"));
      expect(updated.secretId).toEqual(created.secretId);
      expect(updated.valueHash).toEqual(digestTwo);
      yield* releaseParent(parent);
      yield* getJsonUntil<ParentBody>(
        `${parent.url}/?step=2`,
        (body) => body.tokenDigest === digestTwo,
      );

      // A new name is a new secret; the old one goes.
      const replaced = yield* stack.deploy(token(parent.scriptId, "OTHER_TOKEN", "value-two"));
      expect(replaced.secretId).not.toEqual(created.secretId);
      expect(yield* secretsOf(parent.scriptId)).toEqual([
        { id: replaced.secretId, name: "OTHER_TOKEN" },
      ]);
      yield* releaseParent(parent);
      yield* getJsonUntil<ParentBody>(`${parent.url}/?step=3`, (body) => body.tokenDigest === null);

      yield* stack.destroy();
      expect(yield* secretsOf(parent.scriptId)).toEqual([]);
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);

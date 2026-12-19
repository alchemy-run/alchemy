import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Effect from "effect/Effect";
import { getJsonUntil, parentScript, releaseParent, stageName, tags } from "./fixtures/support.ts";

const { test } = Test.make({ providers: Bunny.providers() });

interface ParentBody {
  greeting: string | null;
  salutation: string | null;
}

const variablesOf = (id: number) =>
  scripting.getEdgeScript({ id }).pipe(Effect.map((script) => script.EdgeScriptVariables ?? []));

test.provider(
  "set, update, replace and delete a variable on a script the stack doesn't manage",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const parent = yield* parentScript(stageName(stack.stage, "variable-parent"));

      const created = yield* stack.deploy(
        Bunny.Scripting.Variable("Greeting", {
          scriptId: parent.scriptId,
          name: "GREETING",
          value: "hello",
        }),
      );
      expect(created.variableId).toEqual(expect.any(Number));
      expect(created).toMatchObject({
        scriptId: parent.scriptId,
        name: "GREETING",
        value: "hello",
        required: false,
      });
      expect(yield* variablesOf(parent.scriptId)).toEqual([
        { Id: created.variableId, Name: "GREETING", Required: false, DefaultValue: "hello" },
      ]);
      yield* releaseParent(parent);
      const first = yield* getJsonUntil<ParentBody>(
        `${parent.url}/?step=1`,
        (body) => body.greeting === "hello",
      );
      expect(first.salutation).toBeNull();

      // The value and the required mark change in place.
      const updated = yield* stack.deploy(
        Bunny.Scripting.Variable("Greeting", {
          scriptId: parent.scriptId,
          name: "GREETING",
          value: "bonjour",
          required: true,
        }),
      );
      expect(updated.variableId).toEqual(created.variableId);
      expect(updated.value).toEqual("bonjour");
      expect(updated.required).toEqual(true);
      expect(yield* variablesOf(parent.scriptId)).toEqual([
        { Id: created.variableId, Name: "GREETING", Required: true, DefaultValue: "bonjour" },
      ]);
      yield* releaseParent(parent);
      yield* getJsonUntil<ParentBody>(
        `${parent.url}/?step=2`,
        (body) => body.greeting === "bonjour",
      );

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Bunny.Scripting.Variable("Greeting", {
          scriptId: parent.scriptId,
          name: "GREETING",
          value: "bonjour",
          required: true,
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // A new name is a new variable; the old one goes.
      const replaced = yield* stack.deploy(
        Bunny.Scripting.Variable("Greeting", {
          scriptId: parent.scriptId,
          name: "SALUTATION",
          value: "salut",
        }),
      );
      expect(replaced.variableId).not.toEqual(created.variableId);
      expect(replaced.name).toEqual("SALUTATION");
      expect((yield* variablesOf(parent.scriptId)).map((variable) => variable.Name)).toEqual([
        "SALUTATION",
      ]);
      yield* releaseParent(parent);
      const third = yield* getJsonUntil<ParentBody>(
        `${parent.url}/?step=3`,
        (body) => body.salutation === "salut" && body.greeting === null,
      );
      expect(third).toMatchObject({ greeting: null, salutation: "salut" });

      yield* stack.destroy();
      expect(yield* variablesOf(parent.scriptId)).toEqual([]);
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);

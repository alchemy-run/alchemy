import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as modules from "@distilled.cloud/auth0/unstable/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:actionmodule", "live"];

const fixture = new URL("./fixtures/credentials-exchange.ts", import.meta.url).pathname;

const moduleGone = (moduleId: string) =>
  modules.getActionModule({ id: moduleId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ActionModuleNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const actionGone = (actionId: string) =>
  auth0.getAction({ id: actionId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ActionNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/**
 * A module and an Action that imports its latest version. The Action is
 * not bound to its trigger, so it never runs on the tenant's tokens.
 */
const app = (code: string, dependencies: string[], secret: string) =>
  Effect.gen(function* () {
    const module = yield* Auth0.ActionModule("Helpers", {
      code,
      dependencies,
      secrets: { API_KEY: Redacted.make(secret) },
    });
    const action = yield* Auth0.Action("UsesHelpers", {
      main: fixture,
      trigger: "credentials-exchange",
      env: { GREETING: "hello" },
      bind: false,
      modules: [{ moduleId: module.moduleId, moduleVersionId: module.latestVersionId }],
    });
    return { module, action };
  });

const V1 = "exports.greet = (name) => `hello ${name}`;";
const V2 = "exports.greet = (name) => `hi ${name}`;";

// Action modules are Early Access; the test tenant has them (create
// answered 201 on 2026-12-11).
test.provider(
  "create a module used by an Action, publish a new version, destroy both",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app(V1, [], "one"));
      const { moduleId } = first.module;
      expect(Auth0.hasPhysicalNameShape(first.module.name, 64)).toBe(true);
      expect(first.module.publishedVersionNumber).toEqual(1);
      expect(first.module.latestVersionId).not.toEqual("");

      const fetched = yield* modules.getActionModule({ id: moduleId });
      expect(fetched.code).toEqual(V1);
      expect(fetched.all_changes_published).toBe(true);
      expect(fetched.latest_version?.id).toEqual(first.module.latestVersionId);
      expect(fetched.secrets?.map((secret) => secret.name)).toEqual(["API_KEY"]);

      const action = yield* auth0.getAction({ id: first.action.actionId });
      expect(action.modules?.map((m) => [m.module_id, m.module_version_id])).toEqual([
        [moduleId, first.module.latestVersionId],
      ]);

      // Update in place: new code, a dependency and a new secret value
      // publish version 2, and the Action moves to it.
      const second = yield* stack.deploy(app(V2, ["lodash@4.17.21"], "two"));
      expect(second.module.moduleId).toEqual(moduleId);
      expect(second.module.publishedVersionNumber).toEqual(2);
      expect(second.module.latestVersionId).not.toEqual(first.module.latestVersionId);
      expect(second.module.dependencies).toEqual(["lodash@4.17.21"]);
      expect(second.module.secretsHash).not.toEqual(first.module.secretsHash);

      const refetched = yield* modules.getActionModule({ id: moduleId });
      expect(refetched.code).toEqual(V2);
      expect(refetched.latest_version?.version_number).toEqual(2);
      expect(refetched.dependencies).toEqual([{ name: "lodash", version: "4.17.21" }]);

      const used = yield* modules.getActionModuleActions({ id: moduleId });
      expect(used.actions.map((a) => [a.action_id, a.module_version_id])).toEqual([
        [second.action.actionId, second.module.latestVersionId],
      ]);

      // A redeploy with nothing changed publishes nothing.
      const third = yield* stack.deploy(app(V2, ["lodash@4.17.21"], "two"));
      expect(third.module.publishedVersionNumber).toEqual(2);

      // `list` holds the modules with a generated name.
      const provider = yield* Provider.findProvider(Auth0.ActionModule);
      const listed = yield* provider.list();
      expect(listed.some((module) => module.moduleId === moduleId)).toBe(true);
      expect(listed.every((module) => Auth0.hasPhysicalNameShape(module.name, 64))).toBe(true);

      yield* expectFound(Auth0.ActionModule.lookup({ name: second.module.name }), second.module, {
        ignore: ["secretsHash"],
      });

      // A new API version replaces the module. Under an explicit name kept
      // across the change, the old one goes first: the replacement would find
      // it by that name and take it. Only planned: Auth0 has one API version.
      const generated = yield* stack.plan(
        Auth0.ActionModule("Helpers", { code: V2, apiVersion: "next" }),
      );
      expect(generated.resources.Helpers).toMatchObject({ action: "replace", deleteFirst: false });

      // The Action deletes first: Auth0 refuses to delete a module in use.
      yield* stack.destroy();
      expect(yield* actionGone(second.action.actionId)).toEqual("gone");
      expect(yield* moduleGone(moduleId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a new API version under the same name deletes the old module first",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `alchemy-module-${stack.stage.replace(/[^a-zA-Z0-9]+/g, "-")}`
        .slice(0, 60)
        .toLowerCase();
      const module = (apiVersion?: string) =>
        Auth0.ActionModule("Named", { name, code: V1, apiVersion });
      const first = yield* stack.deploy(module());
      expect(first.name).toEqual(name);
      const next = yield* stack.plan(module("next"));
      expect(next.resources.Named).toMatchObject({ action: "replace", deleteFirst: true });
      yield* stack.destroy();
      expect(yield* moduleGone(first.moduleId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

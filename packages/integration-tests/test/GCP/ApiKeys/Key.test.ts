import * as GCP from "@alchemy.run/gcp";
import { assert, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as apikeys from "@distilled.cloud/gcp/apikeys_v2";
import { isResourceState, State } from "alchemy/State/State";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const waitUntilGone = (name: string) =>
  apikeys.getProjectsLocationsKeys({ name }).pipe(
    Effect.map((key) => ((key.deleteTime ?? "") !== "" ? ("gone" as const) : ("found" as const))),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete an API key",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.ApiKeys.Key("Maps", {
            displayName: "alchemy test maps",
            annotations: { env: "test" },
          });
        }),
      );

      expect(created.name).toContain("/locations/global/keys/");
      expect(created.keyId).toEqual(expect.any(String));
      expect(created.location).toEqual("global");
      expect(created.displayName).toEqual("alchemy test maps");
      expect(created.annotations).toMatchObject({ env: "test" });
      expect(Redacted.isRedacted(created.keyString)).toBe(true);
      expect((reveal(created.keyString) ?? "").length).toBeGreaterThan(0);

      const fetched = yield* apikeys.getProjectsLocationsKeys({
        name: created.name,
      });
      expect(fetched.name).toEqual(created.name);
      expect(fetched.displayName).toEqual("alchemy test maps");
      expect(fetched.annotations?.env).toEqual("test");
      expect(fetched.annotations?.["alchemy-id"]).toEqual(expect.any(String));
      expect(fetched.deleteTime).toBeFalsy();

      const keyString = yield* apikeys.getKeyStringProjectsLocationsKeys({
        name: created.name,
      });
      expect(reveal(keyString.keyString)).toEqual(reveal(created.keyString));

      const program = Effect.gen(function* () {
        return yield* GCP.ApiKeys.Key("Maps", {
          keyId: created.keyId,
          displayName: "alchemy test maps v2",
          annotations: { env: "prod", role: "maps" },
          restrictions: {
            apiTargets: [{ service: "geocoding-backend.googleapis.com" }],
          },
        });
      });
      const updated = yield* stack.deploy(program);

      expect(updated.name).toEqual(created.name);
      expect(updated.keyId).toEqual(created.keyId);
      expect(updated.displayName).toEqual("alchemy test maps v2");
      expect(updated.annotations).toMatchObject({ env: "prod", role: "maps" });
      expect(updated.restrictions?.apiTargets?.[0]?.service).toEqual(
        "geocoding-backend.googleapis.com",
      );
      expect(reveal(updated.keyString)).toEqual(reveal(created.keyString));

      const fetchedUpdate = yield* apikeys.getProjectsLocationsKeys({
        name: created.name,
      });
      expect(fetchedUpdate.displayName).toEqual("alchemy test maps v2");
      expect(fetchedUpdate.annotations?.env).toEqual("prod");
      expect(fetchedUpdate.annotations?.role).toEqual("maps");
      expect(fetchedUpdate.annotations?.["alchemy-id"]).toEqual(expect.any(String));
      expect(fetchedUpdate.restrictions?.apiTargets?.[0]?.service).toEqual(
        "geocoding-backend.googleapis.com",
      );

      expect((yield* stack.plan(program)).resources["Maps"]?.action).toEqual("noop");

      yield* Effect.gen(function* () {
        const state = yield* yield* State;
        const address = { stack: stack.name, stage: stack.stage, fqn: "Maps" };
        const row = yield* state.get(address);
        assert(isResourceState(row) && row.attr !== undefined);
        yield* state.set({
          ...address,
          value: { ...row, attr: { ...row.attr, keyString: reveal(row.attr.keyString) } },
        });
      }).pipe(Effect.provide(stack.state));
      expect((yield* stack.plan(program)).resources["Maps"]?.action).toEqual("update");
      const upgraded = yield* stack.deploy(program);
      expect(upgraded.name).toEqual(created.name);
      expect(Redacted.isRedacted(upgraded.keyString)).toBe(true);
      expect(reveal(upgraded.keyString)).toEqual(reveal(created.keyString));
      expect((yield* stack.plan(program)).resources["Maps"]?.action).toEqual("noop");

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.name);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:apikeys", "live"], timeout: 90_000 },
);

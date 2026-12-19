import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as containers from "@distilled.cloud/bunny/containers";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:containers", "live"];

// bunny.net checks a registry's credentials before saving it. These public
// OCI registries answer any user name and password, so the lifecycle runs
// without a real secret.
const OPEN_REGISTRY = "mcr.microsoft.com";
const OTHER_OPEN_REGISTRY = "registry.k8s.io";

const waitUntilGone = (registryId: number) =>
  containers.getContainerRegistry({ registryId }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("ContainerRegistryNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete a registry",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Registry("Images", {
            type: "oci",
            hostName: OPEN_REGISTRY,
            userName: "alchemy",
            password: Redacted.make("first-password"),
          });
        }),
      );
      expect(created.registryId).toEqual(expect.any(Number));
      expect(created.type).toEqual("oci");
      expect(created.hostName).toEqual(OPEN_REGISTRY);
      expect(created.userName).toEqual("alchemy");

      const fetched = yield* containers.getContainerRegistry({ registryId: created.registryId });
      expect(fetched.displayName).toEqual(created.name);
      expect(fetched.hostName).toEqual(OPEN_REGISTRY);
      expect(fetched.userName).toEqual("alchemy");
      expect(fetched.isPublic).toEqual(false);

      // The user name and the password change in place.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Registry("Images", {
            type: "oci",
            hostName: OPEN_REGISTRY,
            userName: "alchemy-two",
            password: Redacted.make("second-password"),
          });
        }),
      );
      expect(updated.registryId).toEqual(created.registryId);
      expect(updated.userName).toEqual("alchemy-two");

      const refetched = yield* containers.getContainerRegistry({ registryId: created.registryId });
      expect(refetched.userName).toEqual("alchemy-two");
      expect(refetched.lastUpdatedAt).toEqual(expect.any(String));

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Registry("Images", {
            type: "oci",
            hostName: OPEN_REGISTRY,
            userName: "alchemy-two",
            password: Redacted.make("second-password"),
          });
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.registryId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the host changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Registry("Hosted", {
            type: "oci",
            hostName: OPEN_REGISTRY,
            userName: "alchemy",
            password: Redacted.make("password"),
          });
        }),
      );
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.Containers.Registry("Hosted", {
            type: "oci",
            hostName: OTHER_OPEN_REGISTRY,
            userName: "alchemy",
            password: Redacted.make("password"),
          });
        }),
      );
      expect(second.registryId).not.toEqual(first.registryId);
      expect(second.hostName).toEqual(OTHER_OPEN_REGISTRY);
      expect(yield* waitUntilGone(first.registryId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.registryId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "credentials the registry refuses fail with a typed error",
  () =>
    Effect.gen(function* () {
      const error = yield* containers
        .addContainerRegistry({
          displayName: "alchemy-rejected-credentials",
          type: "dockerHub",
          passwordCredentials: {
            userName: "alchemy-no-such-user",
            password: Redacted.make("not-a-token"),
          },
        })
        .pipe(Effect.flip);
      expect(error._tag).toEqual("ContainerRegistryCredentialsRejected");
    }),
  { tags, timeout: 60_000 },
);

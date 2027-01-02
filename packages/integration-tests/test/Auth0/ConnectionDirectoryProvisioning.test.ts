import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:connectiondirectoryprovisioning", "live"];

/**
 * Automatic synchronization needs a real Google Workspace whose administrator
 * completed the connection's setup (Auth0 answers 400 "The connection
 * cannot be synchronized because setup is incomplete…" otherwise). Set
 * `AUTH0_TEST_DIRECTORY=1` with `AUTH0_TEST_GOOGLE_WORKSPACE_DOMAIN`,
 * `AUTH0_TEST_GOOGLE_CLIENT_ID` and `AUTH0_TEST_GOOGLE_CLIENT_SECRET` of such
 * a workspace to run it.
 */
const withDirectory = !!process.env.AUTH0_TEST_DIRECTORY;

/**
 * A Google Workspace connection with fake OAuth credentials. Auth0 checks
 * that `domain` is a Google Workspace domain, so it is `google.com`; nobody
 * can log in through it, and nothing is ever synchronized from it.
 */
const workspace = (options?: { domain: string; clientId: string; clientSecret: string }) =>
  Auth0.Connection("Workspace", {
    strategy: "google-apps",
    options: {
      domain: options?.domain ?? "google.com",
      tenant_domain: options?.domain ?? "google.com",
      client_id: options?.clientId ?? "alchemy-test-client.apps.googleusercontent.com",
      client_secret: options?.clientSecret ?? "alchemy-test-not-a-secret",
      api_enable_users: true,
      api_enable_groups: true,
    },
  });

const provisioningOf = (connectionId: string) =>
  auth0
    .getDirectoryProvisioning({ id: connectionId })
    .pipe(
      Effect.catchTag(["DirectoryProvisioningNotFound", "ConnectionNotFound"], () =>
        Effect.succeed(undefined),
      ),
    );

const groupsOf = (connectionId: string) =>
  auth0.getSynchronizedGroups.items({ id: connectionId, take: 50 }).pipe(
    Stream.runCollect,
    Effect.map((groups) => Array.from(groups, (group) => (group as { id: string }).id).sort()),
  );

const waitUntilGone = (connectionId: string) =>
  provisioningOf(connectionId).pipe(
    Effect.map((found) => (found === undefined ? ("gone" as const) : ("found" as const))),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update and delete directory provisioning on a Google Workspace connection",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const app = (props: Omit<Auth0.ConnectionDirectoryProvisioningProps, "connection">) =>
        Effect.gen(function* () {
          const connection = yield* workspace();
          const provisioning = yield* Auth0.ConnectionDirectoryProvisioning("Directory", {
            connection: connection.connectionId,
            ...props,
          });
          return { connection, provisioning };
        });

      // Default mapping, no groups.
      const first = yield* stack.deploy(app({}));
      const connectionId = first.connection.connectionId;
      expect(first.provisioning.connectionId).toEqual(connectionId);
      expect(first.provisioning.strategy).toEqual("google-apps");
      expect(first.provisioning.synchronizeAutomatically).toBe(false);
      expect(first.provisioning.synchronizeGroups).toEqual("off");
      expect(first.provisioning.mapping.length).toBeGreaterThan(0);
      expect(first.provisioning.synchronizedGroups).toBeUndefined();
      const fetched = yield* provisioningOf(connectionId);
      expect(fetched?.connection_id).toEqual(connectionId);

      // A custom mapping and selected groups.
      const mapping = [
        { idp: "id", auth0: "app_metadata.external_id" },
        { idp: "primaryEmail", auth0: "email" },
      ];
      const second = yield* stack.deploy(
        app({
          mapping,
          synchronizeGroups: "selected",
          synchronizedGroups: ["03fakegroup0001", "03fakegroup0002"],
        }),
      );
      expect(second.provisioning.mapping).toEqual(mapping);
      expect(second.provisioning.synchronizeGroups).toEqual("selected");
      expect(second.provisioning.synchronizedGroups).toEqual([
        "03fakegroup0001",
        "03fakegroup0002",
      ]);
      const updated = yield* provisioningOf(connectionId);
      expect(updated?.mapping).toEqual(mapping);
      expect(updated?.synchronize_groups).toEqual("selected");
      expect(yield* groupsOf(connectionId)).toEqual(["03fakegroup0001", "03fakegroup0002"]);

      // Replace one group, back to every group being off.
      const third = yield* stack.deploy(
        app({ mapping, synchronizeGroups: "off", synchronizedGroups: ["03fakegroup0003"] }),
      );
      expect(third.provisioning.synchronizeGroups).toEqual("off");
      expect(yield* groupsOf(connectionId)).toEqual(["03fakegroup0003"]);

      const provider = yield* Provider.findProvider(Auth0.ConnectionDirectoryProvisioning);
      const listed = yield* provider.list();
      expect(listed.some((found) => found.connectionId === connectionId)).toBe(true);

      // Remove the provisioning, keep the connection.
      yield* stack.deploy(workspace());
      expect(yield* waitUntilGone(connectionId)).toEqual("gone");

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(withDirectory)(
  "automatic synchronization without a completed workspace setup fails with DirectorySetupIncomplete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(
          Effect.gen(function* () {
            const connection = yield* workspace();
            return yield* Auth0.ConnectionDirectoryProvisioning("Directory", {
              connection: connection.connectionId,
              synchronizeAutomatically: true,
            });
          }),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "DirectorySetupIncomplete" });
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(!withDirectory)(
  "synchronize a real Google Workspace directory automatically",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const connection = yield* workspace({
            domain: yield* Config.String("AUTH0_TEST_GOOGLE_WORKSPACE_DOMAIN"),
            clientId: yield* Config.String("AUTH0_TEST_GOOGLE_CLIENT_ID"),
            clientSecret: yield* Config.String("AUTH0_TEST_GOOGLE_CLIENT_SECRET"),
          });
          return yield* Auth0.ConnectionDirectoryProvisioning("Directory", {
            connection: connection.connectionId,
            synchronizeAutomatically: true,
          });
        }),
      );
      expect(deployed.synchronizeAutomatically).toBe(true);
      const fetched = yield* provisioningOf(deployed.connectionId);
      expect(fetched?.synchronize_automatically).toBe(true);
      yield* stack.destroy();
      expect(yield* waitUntilGone(deployed.connectionId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

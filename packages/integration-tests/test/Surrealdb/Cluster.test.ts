import * as Surrealdb from "@alchemy.run/surrealdb";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloud from "@distilled.cloud/surrealdb-cloud";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import {
  asUser,
  createForeignCluster,
  deleteForeignCluster,
  expectClusterGone,
  findClusterByName,
  options,
  pinned,
} from "./support.ts";

const { test } = Test.make(options);

const tags = ["provider:surrealdb", "provider:surrealdb:cluster", "live"];

test.provider(
  "create, change in place, and delete a cluster",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const renamed = yield* pinned("renamed-cluster");
      const app = (props: Surrealdb.ClusterProps) =>
        Surrealdb.Cluster("Cluster", {
          region: "cloudflare-eu",
          locationHint: "weur",
          ...props,
        });

      const created = yield* stack.deploy(app({}));
      const key = { orgID: created.organization, clusterID: created.clusterId };
      expect(created.region).toBe("cloudflare-eu");
      expect(created.locationHint).toBe("weur");
      expect(created.endpoint).toBe(`wss://${created.hostname}/rpc`);
      const observed = yield* cloud.getCluster(key);
      expect(observed.state).toBe("ready");
      expect(observed.name).toBe(created.name);
      const defaults = yield* cloud.getClusterCloudflare(key);
      expect(defaults.capabilities.allow_guests).toBe(false);

      const unchanged = yield* stack.plan(app({}));
      expect(unchanged.resources.Cluster?.action).toBe("noop");

      // Every mutable prop converges on the same cluster.
      const changed = yield* stack.deploy(
        app({
          name: renamed,
          cells: 2,
          allowGuests: true,
          network: { allow: ["203.0.113.0/24"], deny: ["203.0.113.7/32"] },
        }),
      );
      expect(changed).toEqual({ ...created, name: renamed, cells: 2 });
      expect((yield* cloud.getCluster(key)).state).toBe("ready");
      const settings = yield* cloud.getClusterCloudflare(key);
      expect(settings.capabilities.allow_guests).toBe(true);
      expect(settings.network).toEqual({ allow: ["203.0.113.0/24"], deny: ["203.0.113.7/32"] });

      // A forced deploy that changes nothing leaves the cluster alone.
      const { updated_at: before } = yield* cloud.getCluster(key);
      yield* stack.deploy(
        app({
          name: renamed,
          cells: 2,
          allowGuests: true,
          network: { deny: ["203.0.113.7/32"], allow: ["203.0.113.0/24"] },
        }),
        { force: true },
      );
      expect((yield* cloud.getCluster(key)).updated_at).toBe(before);

      // Removing the settings reverts them; the name and the cells are kept.
      const reverted = yield* stack.deploy(app({}));
      expect(reverted).toEqual(changed);
      const restored = yield* cloud.getClusterCloudflare(key);
      expect(restored.capabilities).toEqual(defaults.capabilities);
      expect(restored.network).toEqual(null);

      yield* stack.destroy();
      yield* expectClusterGone(created);
      yield* stack.destroy();
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "changing the region replaces the cluster and what is on it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const app = (region: string) =>
        Effect.gen(function* () {
          const cluster = yield* Surrealdb.Cluster("Cluster", { region });
          const db = yield* Surrealdb.Database("Db", {
            cluster,
            namespace: "app",
            name: "main",
            migrations: `${import.meta.dirname}/fixtures/migrations`,
          });
          const user = yield* Surrealdb.User("App", { database: db, roles: ["EDITOR"] });
          return { cluster, db, user };
        });

      const first = yield* stack.deploy(app("cloudflare-eu"));
      yield* asUser(first.user, "CREATE note SET body = 'first'");

      const second = yield* stack.deploy(app("cloudflare-world"));
      expect(second.cluster.clusterId).not.toBe(first.cluster.clusterId);
      expect(second.cluster.region).toBe("cloudflare-world");
      expect(second.db.cluster.clusterId).toBe(second.cluster.clusterId);
      expect(second.user.endpoint).toBe(second.cluster.endpoint);
      yield* expectClusterGone(first.cluster);

      // The new database is empty, migrated, and open to the user.
      const [, bodies] = yield* asUser<[unknown, string[]]>(
        second.user,
        "CREATE note SET body = 'second'; SELECT VALUE body FROM note",
      );
      expect(bodies).toEqual(["second"]);

      yield* stack.destroy();
      yield* expectClusterGone(second.cluster);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "replacing a cluster with an explicit name deletes the old one first",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* pinned("pinned-cluster");
      const first = yield* stack.deploy(
        Surrealdb.Cluster("Cluster", { name, region: "cloudflare-eu" }),
      );
      const second = yield* stack.deploy(
        Surrealdb.Cluster("Cluster", { name, region: "cloudflare-world" }),
      );
      expect(second.name).toBe(name);
      expect(second.clusterId).not.toBe(first.clusterId);
      yield* expectClusterGone(first);

      yield* stack.destroy();
      yield* expectClusterGone(second);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a cluster created elsewhere is not listed, and is refused unless adopted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* pinned("foreign-cluster");
      yield* deleteForeignCluster(name);
      const foreign = yield* createForeignCluster(name);

      const app = (allow: boolean) =>
        Effect.gen(function* () {
          const own = yield* Surrealdb.Cluster("Own", { region: "cloudflare-eu" });
          const taken = yield* Surrealdb.Cluster("Taken", { name }).pipe(adopt(allow));
          return { own, taken };
        });

      const own = yield* stack.deploy(Surrealdb.Cluster("Own", { region: "cloudflare-eu" }));
      const provider = yield* Provider.findProvider(Surrealdb.Cluster);
      const listed = yield* provider.list();
      expect(listed.find(({ clusterId }) => clusterId === own.clusterId)).toEqual(own);
      expect(listed.map(({ clusterId }) => clusterId)).not.toContain(foreign.id);

      const refused = yield* stack.deploy(app(false)).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(OwnedBySomeoneElse);

      const { taken } = yield* stack.deploy(app(true));
      expect(taken.clusterId).toBe(foreign.id);
      // The props now decide its settings, but not where it is.
      expect(taken.region).toBe("cloudflare-eu");
      const settings = yield* cloud.getClusterCloudflare({
        orgID: taken.organization,
        clusterID: taken.clusterId,
      });
      expect(settings.capabilities.allow_guests).toBe(false);

      // Once adopted, later deploys need no adopt flag.
      const plan = yield* stack.plan(app(false));
      expect(plan.resources.Taken?.action).toBe("noop");

      yield* stack.destroy();
      yield* expectClusterGone(taken);
      yield* expectClusterGone(own);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "an interrupted create is picked up by the next deploy, or removed by destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const app = Surrealdb.Cluster("Cluster", { region: "cloudflare-eu" });
      const interruptedCreate = Effect.gen(function* () {
        const deploying = yield* stack.deploy(app).pipe(Effect.forkChild);
        const cluster = yield* findClusterByName(`${stack.name}-`.toLowerCase()).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("100 millis"),
            until: (found) => found !== undefined,
            times: 200,
          }),
        );
        yield* Fiber.interrupt(deploying);
        return cluster!;
      });

      const left = yield* interruptedCreate;
      const resumed = yield* stack.deploy(app);
      expect(resumed.clusterId).toBe(left.id);
      expect(resumed.name).toBe(left.name);
      yield* stack.destroy();
      yield* expectClusterGone(resumed);

      const abandoned = yield* interruptedCreate;
      yield* stack.destroy();
      yield* expectClusterGone({
        organization: resumed.organization,
        clusterId: abandoned.id,
      });
    }),
  { tags, timeout: 180_000 },
);

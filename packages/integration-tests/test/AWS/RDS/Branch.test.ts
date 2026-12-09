import * as AWS from "@alchemy.run/aws";
import { Network } from "@alchemy.run/aws/EC2/Network";
import { SecurityGroup } from "@alchemy.run/aws/EC2/SecurityGroup";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { MigrationRunner } from "@alchemy.run/aws/RDS";
import { Aurora } from "@alchemy.run/aws/RDS/Aurora";
import { Branch, type BranchProps } from "@alchemy.run/aws/RDS/Branch";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Lambda from "@distilled.cloud/aws/lambda";
import * as rds from "@distilled.cloud/aws/rds";
import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import * as Provider from "alchemy/Provider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { expectAllMissing } from "../lookup.ts";
import RdsBranchConnectFunctionLive, {
  RdsBranchConnectFunction,
} from "./fixtures/branch-connect-handler.ts";
import { RdsBranchConnectInfra } from "./fixtures/branch-connect-infra.ts";

// Branching is in preview in us-east-2, eu-central-1 and ap-south-1 only, so
// the suite runs the profile's own environment moved to one of them.
const BRANCH_REGION = "us-east-2";
const branchEnvironment = Layer.effect(
  AWSEnvironment,
  Effect.gen(function* () {
    const profileEnvironment = yield* AWSEnvironment;
    return Effect.map(profileEnvironment, (environment) => ({
      ...environment,
      region: BRANCH_REGION,
    }));
  }),
).pipe(Layer.provide(AWS.providers()));

const { test } = Test.make({
  providers: AWS.providers().pipe(Layer.provide(branchEnvironment)),
});

const tags = ["provider:aws", "provider:aws:rds", "live"];

const output = {
  branchName: "preview",
  dbClusterIdentifier: "app-prod",
} as Branch["Attributes"];

const callDiff = (olds: BranchProps, news: BranchProps, expiresAt?: string) =>
  Effect.gen(function* () {
    const provider = yield* Provider.findProvider(Branch);
    return yield* provider.diff!({
      id: "Preview",
      fqn: "Preview",
      instanceId: "preview",
      olds,
      news,
      oldBindings: undefined as never,
      newBindings: undefined as never,
      output: { ...output, expiresAt, migrationsTable: undefined, migrationsHashes: {} },
    });
  });

const base: BranchProps = { cluster: "app-prod" };

// Aurora deletes a branch when its lifetime ends. The next deploy has to
// reconcile it, which forks a fresh one, rather than plan nothing.
test.provider(
  "diff: an expired branch plans an update, a live one plans nothing",
  () =>
    Effect.gen(function* () {
      expect(yield* callDiff(base, base, "2020-01-01T00:00:00.000Z")).toEqual({
        action: "update",
      });
      expect(yield* callDiff(base, base, "2999-01-01T00:00:00.000Z")).toBeUndefined();
    }),
  { tags },
);

// A branch has no modify operation: every setting but tags is fixed when it
// is created.
test.provider(
  "diff: creation settings replace the branch, tags update it in place",
  () =>
    Effect.gen(function* () {
      // A generated name changes with the replacement: created first.
      const replace = { action: "replace", deleteFirst: false };
      expect(yield* callDiff(base, { ...base, ttl: "7 days" })).toEqual(replace);
      expect(yield* callDiff(base, { ...base, maxCapacity: 4 })).toEqual(replace);
      expect(yield* callDiff(base, { ...base, autoPause: "10 minutes" })).toEqual(replace);
      expect(yield* callDiff(base, { ...base, parentBranch: "staging" })).toEqual(replace);
      expect(yield* callDiff(base, { cluster: "app-staging" })).toEqual(replace);
      expect(yield* callDiff(base, { ...base, name: "other" })).toEqual(replace);
      // An explicit name is unique within the cluster: freed first.
      const named = { ...base, name: "preview" };
      expect(yield* callDiff(named, { ...named, maxCapacity: 4 })).toEqual({
        action: "replace",
        deleteFirst: true,
      });
      expect(yield* callDiff(named, named)).toBeUndefined();
      // The cluster's ARN names the same cluster as its identifier.
      expect(
        yield* callDiff(base, {
          cluster: "arn:aws:rds:us-east-2:123456789012:cluster:app-prod",
        }),
      ).toBeUndefined();
      // The default lifetime written out is no change.
      expect(yield* callDiff(base, { ...base, ttl: "90 days" })).toBeUndefined();
      // A child expires with its parent, so its `ttl` never counts.
      expect(
        yield* callDiff({ ...base, parentBranch: "staging" }, { ...base, parentBranch: "staging" }),
      ).toBeUndefined();
      expect(yield* callDiff(base, { ...base, tags: { team: "data" } })).toBeUndefined();
    }),
  { tags },
);

// Out-of-range props fail the deploy with a typed error before any RDS
// call, rather than with whatever error Aurora returns. The cluster doesn't
// exist, so a deploy that reached RDS would fail differently.
test.provider(
  "deploy rejects out-of-range props before calling RDS",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const cluster = "alchemy-nonexistent-cluster";
      const invalid: Omit<BranchProps, "cluster">[] = [
        { name: "1-starts-with-a-digit" },
        { name: "has_an_underscore" },
        { name: "ends-with-a-hyphen-" },
        { name: "two--hyphens" },
        { name: "a".repeat(64) },
        { parentBranch: "staging", ttl: "1 day" },
        { ttl: "30 minutes" },
        { ttl: "91 days" },
        { maxCapacity: 0.5 },
        { maxCapacity: 2.3 },
        { maxCapacity: 64.5 },
        { autoPause: "1 minute" },
        { autoPause: "25 hours" },
      ];
      for (const props of invalid) {
        const error = yield* stack
          .deploy(Branch("Invalid", { cluster, ...props }))
          .pipe(Effect.flip);
        expect({ props, tag: error._tag }).toEqual({ props, tag: "RDSBranchInvalidProps" });
      }
      yield* stack.destroy();
    }),
  { tags },
);

// A branch name RDS can never hold is as missing as one it doesn't hold.
test.provider(
  "lookup of a missing or malformed branch name fails with LookupNotFoundError",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const dbClusterIdentifier = "alchemy-nonexistent-cluster";
      yield* expectAllMissing(stack, {
        "missing-branch": Branch.lookup({ dbClusterIdentifier, branchName: "missing" }).branchName,
        "malformed-branch": Branch.lookup({ dbClusterIdentifier, branchName: "1_not_a_name" })
          .branchName,
      });
    }),
  { tags },
);

// Ungated probe: the typed not-found tags the provider's read and delete
// paths depend on.
test.provider(
  "describeBranches on a nonexistent cluster fails with a typed not-found tag",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        rds.describeBranches({
          DBClusterIdentifier: "alchemy-nonexistent-cluster",
          BranchName: "alchemy-nonexistent-branch",
        }),
      );
      expect(["BranchNotFoundFault", "DBClusterNotFoundFault"]).toContain(error._tag);
      const malformed = yield* Effect.flip(
        rds.describeBranches({
          DBClusterIdentifier: "alchemy-nonexistent-cluster",
          BranchName: "1_not_a_name",
        }),
      );
      expect(malformed._tag).toBe("InvalidBranchName");
    }),
  { tags },
);

const describeBranch = (dbClusterIdentifier: string, branchName: string) =>
  rds.describeBranches({ DBClusterIdentifier: dbClusterIdentifier, BranchName: branchName }).pipe(
    Effect.map((response) => response.Branches?.[0]),
    Effect.catchTag(["BranchNotFoundFault", "DBClusterNotFoundFault"], () => Effect.undefined),
  );

// An Aurora cluster plus its writer takes ~10 minutes to create and as long
// to delete, so the whole lifecycle shares one cluster.
test.provider.skipIf(!!process.env.FAST)(
  "branches a cluster, applies migrations to the branch only, re-forks on a setting change, then destroys",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const clusterMigrations = yield* fs.makeTempDirectoryScoped({
        prefix: "alchemy-rds-branch-cluster-",
      });
      const branchMigrations = yield* fs.makeTempDirectoryScoped({
        prefix: "alchemy-rds-branch-",
      });
      const users = "CREATE TABLE users (id INT PRIMARY KEY, name TEXT NOT NULL);";
      yield* fs.writeFileString(path.join(clusterMigrations, "0001_users.sql"), users);
      yield* fs.writeFileString(path.join(branchMigrations, "0001_users.sql"), users);
      yield* fs.writeFileString(
        path.join(branchMigrations, "0002_posts.sql"),
        "CREATE TABLE posts (id INT PRIMARY KEY, title TEXT NOT NULL);",
      );

      const program = (preview: Pick<BranchProps, "maxCapacity" | "tags">) =>
        Effect.gen(function* () {
          const net = yield* Network("BranchNet", { cidrBlock: "10.57.0.0/16" });
          const runnerSecurityGroup = yield* SecurityGroup("BranchRunnerSecurityGroup", {
            vpcId: net.vpcId,
            description: "alchemy Aurora branch test migration runner",
          });
          const securityGroup = yield* SecurityGroup("BranchDbSecurityGroup", {
            vpcId: net.vpcId,
            description: "alchemy Aurora branch test",
            ingress: [
              {
                ipProtocol: "tcp",
                fromPort: 5432,
                toPort: 5432,
                referencedGroupId: runnerSecurityGroup.groupId,
              },
            ],
          });
          const runner = yield* MigrationRunner("BranchMigrationRunner", {
            subnetIds: net.privateSubnetIds,
            securityGroupIds: [runnerSecurityGroup.groupId],
          });
          // A cluster with the Data API enabled can't be branched.
          const db = yield* Aurora("BranchDb", {
            subnetIds: net.privateSubnetIds,
            securityGroupIds: [securityGroup.groupId],
            dataApi: false,
            migrations: clusterMigrations,
            migrationsTransport: runner,
          });
          const previewBranch = yield* Branch("Preview", {
            cluster: db.cluster,
            ttl: "2 hours",
            autoPause: "10 minutes",
            migrations: branchMigrations,
            migrationsTransport: runner,
            migrationsSecretArn: db.secret.secretArn,
            ...preview,
          });
          // A branch of a branch: no `ttl`, it expires with its parent.
          const feature = yield* Branch("Feature", {
            cluster: db.cluster,
            parentBranch: previewBranch,
          });
          return {
            clusterArn: db.cluster.dbClusterArn,
            clusterIdentifier: db.cluster.dbClusterIdentifier,
            clusterEndpoint: db.cluster.endpoint,
            secretArn: db.secret.secretArn,
            runnerArn: runner.functionArn,
            preview: previewBranch,
            feature,
          };
        });

      // Out-of-band: both databases are private, so query them through the
      // runner, at the endpoint under test.
      const applied = (
        deployed: { runnerArn: string; secretArn: string },
        host: string | undefined,
      ) =>
        Effect.gen(function* () {
          const secret = yield* secretsmanager.getSecretValue({ SecretId: deployed.secretArn });
          const credentials = JSON.parse(
            typeof secret.SecretString === "string"
              ? secret.SecretString
              : Redacted.value(secret.SecretString!),
          ) as { username: string; password: string };
          const response = yield* Lambda.invoke({
            FunctionName: deployed.runnerArn,
            Payload: JSON.stringify({
              op: "query",
              target: { dialect: "postgres", host, port: 5432, database: "app", ...credentials },
              sql: "SELECT name FROM __alchemy_migrations ORDER BY id;",
            }),
          });
          const body = yield* response.Payload!.pipe(Stream.decodeText(), Stream.mkString);
          const parsed = JSON.parse(body) as { ok: boolean; rows?: Array<{ name: string }> };
          expect(parsed.ok).toBe(true);
          return (parsed.rows ?? []).map((row) => row.name);
        });

      yield* stack.destroy();

      const created = yield* stack.deploy(program({ maxCapacity: 2 }));
      expect(created.preview.status).toBe("available");
      expect(created.preview.dbClusterIdentifier).toBe(created.clusterIdentifier);
      expect(created.preview.sourceArn).toBe(created.clusterArn);
      expect(created.preview.endpoint).toBeDefined();
      expect(created.preview.branchResourceId).toMatch(/^br-/);
      expect(created.feature.sourceArn).toBe(created.preview.branchArn);

      // Out-of-band: the settings fixed at creation.
      const observed = yield* describeBranch(created.clusterIdentifier, created.preview.branchName);
      expect(observed?.Status).toBe("available");
      expect(observed?.TtlSeconds).toBe(7200);
      expect(observed?.ScalingConfiguration).toEqual({
        MaxCapacity: 2,
        SecondsUntilAutoPause: 600,
      });
      expect(observed?.RootArn).toBe(created.clusterArn);

      // The pending migration ran on the branch and not on its source.
      expect(Object.keys(created.preview.migrationsHashes).sort()).toEqual([
        "0001_users.sql",
        "0002_posts.sql",
      ]);
      expect(yield* applied(created, created.preview.endpoint)).toEqual([
        "0001_users.sql",
        "0002_posts.sql",
      ]);
      expect(yield* applied(created, created.clusterEndpoint)).toEqual(["0001_users.sql"]);

      // Unchanged redeploy plans no update.
      const plan = yield* stack.plan(program({ maxCapacity: 2 }));
      for (const [fqn, resource] of Object.entries(plan.resources)) {
        expect({ fqn, action: resource.action }).toEqual({ fqn, action: "noop" });
      }

      // Tags are the one setting that updates in place.
      const tagged = yield* stack.deploy(program({ maxCapacity: 2, tags: { team: "data" } }));
      expect(tagged.preview.branchResourceId).toBe(created.preview.branchResourceId);
      const taggedBranch = yield* describeBranch(
        created.clusterIdentifier,
        created.preview.branchName,
      );
      expect(taggedBranch?.TagList).toContainEqual({ Key: "team", Value: "data" });

      // Any other setting forks a new branch from the cluster, and its
      // child with it.
      expect(
        (yield* stack.plan(program({ maxCapacity: 4, tags: { team: "data" } }))).resources.Preview,
      ).toMatchObject({ action: "replace" });
      const replaced = yield* stack.deploy(program({ maxCapacity: 4, tags: { team: "data" } }));
      expect(replaced.preview.branchResourceId).not.toBe(created.preview.branchResourceId);
      expect(replaced.preview.maxCapacity).toBe(4);
      expect(replaced.feature.sourceArn).toBe(replaced.preview.branchArn);
      expect(yield* applied(replaced, replaced.preview.endpoint)).toEqual([
        "0001_users.sql",
        "0002_posts.sql",
      ]);

      const provider = yield* Provider.findProvider(Branch);
      const all = yield* provider.list();
      expect(all.some((branch) => branch.branchArn === replaced.preview.branchArn)).toBe(true);

      yield* stack.destroy();

      expect(
        yield* describeBranch(replaced.clusterIdentifier, replaced.preview.branchName),
      ).toBeUndefined();
      expect(
        yield* describeBranch(replaced.clusterIdentifier, replaced.feature.branchName),
      ).toBeUndefined();
    }),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:lambda", "provider:aws:rds", "live"],
    timeout: 3_600_000,
  },
);

class NotReady extends Data.TaggedError("NotReady")<{
  readonly message: string;
}> {}

// A fresh function URL (DNS, IAM propagation, VPC ENI attachment), paused
// branch compute and the first TLS handshake take a while to settle.
const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(
              new NotReady({
                message: `${request.method} ${request.url} -> ${response.status}: ${body}`,
              }),
            ),
          ),
    ),
    Effect.tapError((error) => Effect.logWarning(error.message)),
    Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 36 }),
  );

// Aurora's shortest branch lifetime is one hour, so this case spends an hour
// waiting for the branch to expire, on top of the cluster's create and the
// Lambda's ENI release on destroy.
test.provider.skipIf(!!process.env.FAST)(
  "a Function connects to a branch with the cluster's secret and IAM auth, and to the branch re-forked after it expires",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const { network, endpointSecurityGroup, db, branch } = yield* RdsBranchConnectInfra;
        // The Lambda sits in isolated subnets; it reaches Secrets Manager
        // through an interface endpoint.
        yield* AWS.EC2.VpcEndpoint("BranchConnectSecretsManagerEndpoint", {
          vpcId: network.vpcId,
          serviceName: `com.amazonaws.${BRANCH_REGION}.secretsmanager`,
          vpcEndpointType: "Interface",
          subnetIds: network.privateSubnetIds,
          securityGroupIds: [endpointSecurityGroup.groupId],
          privateDnsEnabled: true,
        });
        const fn = yield* RdsBranchConnectFunction;
        return {
          functionUrl: fn.functionUrl,
          clusterIdentifier: db.cluster.dbClusterIdentifier,
          clusterEndpoint: db.cluster.endpoint,
          branch,
        };
      }).pipe(Effect.provide(RdsBranchConnectFunctionLive));

      // Connects both ways, at the branch's own endpoint.
      const roundTrip = Effect.fn(function* (deployed: {
        functionUrl: string | undefined;
        clusterEndpoint: string | undefined;
        branch: Branch["Attributes"];
      }) {
        expect(deployed.functionUrl).toBeTruthy();
        const baseUrl = deployed.functionUrl!.replace(/\/+$/, "");
        expect(deployed.branch.endpoint).toBeDefined();
        expect(deployed.branch.endpoint).not.toBe(deployed.clusterEndpoint);

        expect(yield* send(HttpClientRequest.get(`${baseUrl}/connect-info`))).toEqual({
          host: deployed.branch.endpoint,
          port: 5432,
          database: "app",
          username: "app",
          hasPassword: true,
          ssl: true,
        });
        // The cluster's password works on the branch; bootstraps the IAM
        // user there.
        expect(yield* send(HttpClientRequest.post(`${baseUrl}/setup-iam-user`))).toEqual({
          rows: [{ user: "app" }],
        });
        // Only works when `rds-db:connect` targets the branch's resource id.
        expect(yield* send(HttpClientRequest.get(`${baseUrl}/iam-user`))).toEqual({
          rows: [{ user: "app_iam" }],
        });
      });

      const created = yield* stack.deploy(program);
      expect(created.branch.ttlSeconds).toBe(3600);
      yield* roundTrip(created);

      // Aurora deletes the branch when its hour is up.
      const expired = yield* describeBranch(
        created.clusterIdentifier,
        created.branch.branchName,
      ).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("1 minute"),
          until: (branch) => branch === undefined,
          times: 90,
        }),
      );
      expect(expired).toBeUndefined();

      // The next deploy forks a fresh branch under the same name, and the
      // Function follows it to its new endpoint and resource id.
      expect((yield* stack.plan(program)).resources.BranchConnectBranch).toMatchObject({
        action: "update",
      });
      const reforked = yield* stack.deploy(program);
      expect(reforked.branch.branchName).toBe(created.branch.branchName);
      expect(reforked.branch.branchResourceId).not.toBe(created.branch.branchResourceId);
      expect(reforked.branch.status).toBe("available");
      yield* roundTrip(reforked);

      yield* stack.destroy();

      expect(
        yield* describeBranch(reforked.clusterIdentifier, reforked.branch.branchName),
      ).toBeUndefined();
    }),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:lambda", "provider:aws:rds", "live"],
    timeout: 10_800_000,
  },
);

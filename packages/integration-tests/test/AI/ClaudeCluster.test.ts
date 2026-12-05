import * as AWS from "@alchemy.run/aws";
import * as Cluster from "@alchemy.run/effect-cluster";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as iam from "@distilled.cloud/aws/iam";
import * as lambda from "@distilled.cloud/aws/lambda";
import * as s3 from "@distilled.cloud/aws/s3";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ClaudeClusterFront from "./hosted/claude-cluster/front.ts";
import { NotesBucket } from "./hosted/claude-cluster/notes.ts";

const testOptions = { providers: Layer.mergeAll(AWS.providers(), Cluster.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClaudeCluster", import.meta.url);

let baseUrl = "";
let functionName = "";
let roleName = "";
let bucketName = "";

const call = Effect.fn(function* (path: string, query: Record<string, string> = {}) {
  const response = yield* HttpClient.get(`${baseUrl}/${path}?${new URLSearchParams(query)}`);
  const body = yield* response.text;
  if (response.status !== 200) return yield* Effect.fail(new Error(`${response.status} ${body}`));
  return JSON.parse(body) as { text?: string };
});

/** Out-of-band reads run with the AWS credentials and region the stack deploys with. */
const aws = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Core.withProviders(effect, testOptions, sharedStack.name);

// Sessions of Claude Managed Agents, each an Effect Cluster entity on an ECS
// Fargate runner, called from a Lambda Function through the pool's gateway.
describe.skipIf(!!process.env.FAST).sequential(
  "processes on Claude Managed Agents, on Effect Cluster runners",
  {
    tags: [
      "provider:aws",
      "provider:aws:bedrock",
      "provider:aws:bedrockagentcore",
      "provider:cluster",
      "provider:cluster:ai",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        const front = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const front = yield* ClaudeClusterFront;
            const bucket = yield* NotesBucket;
            return {
              bucketName: bucket.bucketName,
              url: front.functionUrl,
              functionName: front.functionName,
              roleName: front.roleName,
            };
          }),
        );
        baseUrl = String(front.url).replace(/\/+$/, "");
        functionName = front.functionName;
        roleName = front.roleName;
        bucketName = front.bucketName;
        yield* call("ready/x").pipe(
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 60 }),
        );
      }),
      { timeout: 2_400_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 1_800_000 });

    test(
      "a session's turn runs on a runner, which signs for Bedrock itself",
      Effect.gen(function* () {
        // The runner joins the cluster a moment after the front serves, and
        // its role's policy takes a moment to reach the service.
        const answer = yield* call("ask/one", { text: "Add 7 and 8." }).pipe(
          Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 12 }),
        );
        // Only the runner's handler adds the thousand.
        expect(answer.text).toContain("1015");
        yield* call("delete/one");
      }),
      { timeout: 420_000 },
    );

    test(
      "a plain entity's binding is the runners' too: it writes as their task role",
      aws(
        Effect.gen(function* () {
          const answer = yield* call("note/first", { text: "written by a runner" }).pipe(
            Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 12 }),
          );
          expect(answer.text).toBe("first");
          const stored = yield* s3.getObject({ Bucket: bucketName, Key: "notes/first.txt" });
          const body =
            stored.Body === undefined
              ? ""
              : yield* stored.Body.pipe(Stream.decodeText(), Stream.mkString);
          expect(body).toBe("written by a runner");
        }),
      ),
      { timeout: 300_000 },
    );

    test(
      "the caller is granted nothing of the sessions it calls",
      aws(
        Effect.gen(function* () {
          const names = yield* iam.listRolePolicies
            .items({ RoleName: roleName })
            .pipe(Stream.runCollect);
          const documents = yield* Effect.forEach(Array.from(names), (PolicyName) =>
            Effect.map(iam.getRolePolicy({ RoleName: roleName, PolicyName }), (policy) =>
              decodeURIComponent(policy.PolicyDocument),
            ),
          );
          expect(documents.join("\n")).not.toContain("bedrock");
          expect(documents.join("\n")).not.toContain("s3:PutObject");
          // What the session's Layer binds is in no variable of the caller's.
          const configured = yield* lambda.getFunctionConfiguration({ FunctionName: functionName });
          const variables = Object.keys(configured.Environment?.Variables ?? {});
          expect(variables.filter((name) => name.startsWith("BEDROCK_AGENT_SESSION"))).toEqual([]);
          // A runner signs as its task role: no user and no key was made for it.
          const users = yield* iam.listUsers.items({}).pipe(Stream.runCollect);
          expect(
            Array.from(users).filter((user) => user.UserName.includes("ClaudeCluster")),
          ).toEqual([]);
        }),
      ),
      { timeout: 120_000 },
    );
  },
);

import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as efs from "@distilled.cloud/aws/efs";
import * as iam from "@distilled.cloud/aws/iam";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import MountsRuntimeLive, { Durable, MountsRuntime } from "./fixtures/runtime-mounts.ts";

const { test } = Test.make({ providers: AWS.providers() });

// The same session across versions: a session id is at least 33 characters.
const session = "alchemy-runtime-mounts-test-session-1";

test.provider.skipIf(!!process.env.FAST)(
  "mount bindings: EFS outlives a new version, session storage does not",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const durable = yield* Durable;
        const runtime = yield* MountsRuntime;
        return { durable, runtime };
      }).pipe(Effect.provide(MountsRuntimeLive));
      const deploy = (marker: string) =>
        stack
          .deploy(program)
          .pipe(
            Effect.provide(
              ConfigProvider.layer(ConfigProvider.fromUnknown({ MOUNTS_TEST_MARKER: marker })),
            ),
          );

      const invoke = (arn: string, payload: object) =>
        agentcore
          .invokeAgentRuntime({
            agentRuntimeArn: arn,
            runtimeSessionId: session,
            payload: JSON.stringify(payload),
          })
          .pipe(
            Effect.flatMap((response) =>
              response.response === undefined
                ? Effect.succeed("")
                : response.response.pipe(Stream.decodeText(), Stream.mkString),
            ),
            Effect.map((text) => JSON.parse(text) as Record<string, string | null>),
            // A failed mount is answered within its 30 second timeout: say why.
            Effect.tapError((error) => Effect.logError("invoke failed", error)),
            // A new session starts a microVM, and a role's new policy takes a moment.
            Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 6 }),
          );

      const first = yield* deploy("first");
      const arn = first.runtime.agentRuntimeArn;

      // The bindings mounted both, on the second platform version.
      const observed = yield* control.getAgentRuntime({
        agentRuntimeId: first.runtime.agentRuntimeId,
      });
      expect(observed.platformVersion).toBe("V2");
      expect(observed.filesystemConfigurations).toEqual(
        expect.arrayContaining([
          {
            efsAccessPoint: {
              accessPointArn: first.durable.accessPointArn,
              mountPath: "/mnt/durable",
            },
          },
          { sessionStorage: { mountPath: "/mnt/scratch" } },
        ]),
      );
      // The role may mount the access point through the regional endpoint.
      const policy = yield* iam.getRolePolicy({
        RoleName: first.runtime.roleName!,
        PolicyName: "bindings",
      });
      const document = decodeURIComponent(policy.PolicyDocument);
      expect(document).toContain("elasticfilesystem-endpoint:ClientMount");
      expect(document).toContain(first.durable.accessPointArn);

      expect(yield* invoke(arn, { write: "note" })).toMatchObject({ wrote: "note" });
      expect(yield* invoke(arn, { read: "note" })).toMatchObject({
        marker: "first",
        durable: "first",
        scratch: "first",
      });

      // A new version; the session ends, as an idle one would, and resumes on it.
      const second = yield* deploy("second");
      expect(Number(second.runtime.agentRuntimeVersion)).toBeGreaterThan(
        Number(first.runtime.agentRuntimeVersion),
      );
      yield* agentcore.stopRuntimeSession({ agentRuntimeArn: arn, runtimeSessionId: session });
      const after = yield* invoke(arn, { read: "note" }).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("5 seconds"),
          until: (answer) => answer.marker === "second",
          times: 24,
        }),
      );
      expect(after).toMatchObject({ marker: "second", durable: "first", scratch: null });

      yield* stack.destroy();
      const fileSystem = yield* efs
        .describeFileSystems({ FileSystemId: first.durable.fileSystemId })
        .pipe(
          Effect.map((found) => found.FileSystems?.[0]?.LifeCycleState ?? "deleted"),
          Effect.catchTag("FileSystemNotFound", () => Effect.succeed("deleted")),
        );
      expect(["deleted", "deleting"]).toContain(fileSystem);
    }),
  {
    timeout: 1_500_000,
    tags: ["provider:aws", "provider:aws:bedrockagentcore", "provider:aws:efs", "live"],
  },
);

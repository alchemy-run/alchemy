import * as AWS from "@alchemy.run/aws";
import { RuntimeEndpoint } from "@alchemy.run/aws/BedrockAgentCore";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as iam from "@distilled.cloud/aws/iam";
import * as s3 from "@distilled.cloud/aws/s3";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ProgramCallerLive, { ProgramCaller } from "./fixtures/runtime-caller.ts";
import ProgramRuntimeLive, { Notes, ProgramRuntime } from "./fixtures/runtime-program.ts";

const { test } = Test.make({ providers: AWS.providers() });

test.provider.skipIf(!!process.env.FAST)(
  "a runtime hosts a program: built, invoked as its own role, changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const notes = yield* Notes;
        const runtime = yield* ProgramRuntime;
        const caller = yield* ProgramCaller;
        // Callers of this endpoint stay on the first version.
        const endpoint = yield* RuntimeEndpoint("Stable", {
          agentRuntimeId: runtime.agentRuntimeId,
          agentRuntimeVersion: "1",
        });
        return {
          bucketName: notes.bucketName,
          runtime,
          endpoint,
          url: caller.functionUrl,
        };
      }).pipe(Effect.provide(Layer.mergeAll(ProgramRuntimeLive, ProgramCallerLive)));

      // The program's environment is read at deploy.
      const deploy = (marker: string) =>
        stack
          .deploy(program)
          .pipe(
            Effect.provide(
              ConfigProvider.layer(ConfigProvider.fromUnknown({ PROGRAM_TEST_MARKER: marker })),
            ),
          );

      // A new session starts a microVM, and a role's new policy takes a moment.
      const invoke = (base: string, session: string, note: string, marker: string) =>
        HttpClient.get(`${base}?${new URLSearchParams({ session, note })}`).pipe(
          Effect.flatMap((response) => response.json),
          Effect.map((json) => json as { status?: number; body?: string; error?: string }),
          // Whatever the caller answered is the failure, so a case says what went wrong.
          Effect.flatMap((answer) =>
            (answer.body ?? "").includes(`"marker":"${marker}"`)
              ? Effect.succeed(answer)
              : Effect.fail(new Error(JSON.stringify(answer))),
          ),
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 24 }),
        );
      const stored = (bucket: string, note: string) =>
        s3
          .getObject({ Bucket: bucket, Key: `notes/${note}.txt` })
          .pipe(
            Effect.flatMap((object) =>
              object.Body === undefined
                ? Effect.succeed("")
                : object.Body.pipe(Stream.decodeText(), Stream.mkString),
            ),
          );

      const first = yield* deploy("first");
      const base = String(first.url).replace(/\/+$/, "");
      expect(first.runtime.roleName).toBeTruthy();
      expect(first.runtime.imageUri).toContain(".dkr.ecr.");

      // The runtime Alchemy declared runs the image it built, as the role it made.
      const observed = yield* control.getAgentRuntime({
        agentRuntimeId: first.runtime.agentRuntimeId,
      });
      expect(observed.agentRuntimeArtifact?.containerConfiguration?.containerUri).toBe(
        first.runtime.imageUri,
      );
      expect(observed.roleArn).toContain(`:role/${first.runtime.roleName}`);

      // The program answers an invocation, and writes with its own role.
      const answer = yield* invoke(base, "1", "alpha", "first");
      expect(answer.body).toContain('"wrote":"alpha"');
      expect(yield* stored(first.bucketName, "alpha")).toBe("first:alpha");

      // Its bindings are the role's policy: nothing else was granted.
      const policy = yield* iam.getRolePolicy({
        RoleName: first.runtime.roleName!,
        PolicyName: "bindings",
      });
      expect(decodeURIComponent(policy.PolicyDocument)).toContain("s3:PutObject");

      // Another environment is a new version of the same runtime.
      const second = yield* deploy("second");
      expect(second.runtime.agentRuntimeId).toBe(first.runtime.agentRuntimeId);
      expect(Number(second.runtime.agentRuntimeVersion)).toBeGreaterThan(
        Number(first.runtime.agentRuntimeVersion),
      );
      // The runtime moved on; the endpoint still serves the version it names.
      const pinned = yield* control.getAgentRuntimeEndpoint({
        agentRuntimeId: first.runtime.agentRuntimeId,
        endpointName: Redacted.make(first.endpoint.name),
      });
      expect(pinned.liveVersion).toBe("1");
      expect(pinned.status).toBe("READY");

      // A session keeps the version it started on: a new one runs the new program.
      yield* invoke(base, "2", "beta", "second");
      expect(yield* stored(first.bucketName, "beta")).toBe("second:beta");

      yield* stack.destroy();
      // A runtime with sessions still open takes a few minutes to go.
      const gone = yield* control
        .getAgentRuntime({ agentRuntimeId: first.runtime.agentRuntimeId })
        .pipe(
          Effect.map((found) => found.status as string),
          Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("GONE")),
          Effect.repeat({
            schedule: Schedule.spaced("10 seconds"),
            until: (status) => status === "GONE",
            times: 30,
          }),
        );
      expect(gone).toBe("GONE");
      const role = yield* Effect.flip(iam.getRole({ RoleName: first.runtime.roleName! }));
      expect(role._tag).toBe("NoSuchEntityException");
    }),
  {
    timeout: 1_500_000,
    tags: [
      "provider:aws",
      "provider:aws:bedrockagentcore",
      "provider:aws:lambda",
      "provider:aws:s3",
      "live",
    ],
  },
);

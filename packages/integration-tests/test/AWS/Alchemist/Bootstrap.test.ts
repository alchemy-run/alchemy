import * as AWS from "@alchemy.run/aws";
import * as Aws from "@alchemy.run/aws/Alchemist";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as s3 from "@distilled.cloud/aws/s3";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:s3", "live"];

/**
 * Write the testing account's credentials to a dotenv file, as a CI job
 * exports them, and return its path for `--env-file`.
 */
const envFileWithCredentials = Effect.fn(function* (options: { readonly withRegion: boolean }) {
  const { accountId, region, credentials } = yield* AWSEnvironment.current;
  const keys = yield* credentials;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-aws-bootstrap-" });
  const envFile = path.join(dir, "ci.env");
  const lines = [
    `AWS_ACCESS_KEY_ID=${reveal(keys.accessKeyId)}`,
    `AWS_SECRET_ACCESS_KEY=${reveal(keys.secretAccessKey)}`,
    ...(keys.sessionToken === undefined ? [] : [`AWS_SESSION_TOKEN=${reveal(keys.sessionToken)}`]),
    ...(options.withRegion ? [`AWS_REGION=${region}`] : []),
  ];
  yield* fs.writeFileString(envFile, lines.join("\n"));
  return { envFile, accountId, region };
});

test.provider(
  "bootstrap signs with environment credentials when no --aws-profile is given",
  () =>
    Effect.gen(function* () {
      const { envFile, accountId, region } = yield* envFileWithCredentials({ withRegion: true });

      const result = yield* Aws.bootstrap({ envFile });
      expect(result.accountId).toBe(accountId);
      expect(result.region).toBe(region);
      yield* s3.headBucket({ Bucket: result.bucketName });
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);

test.provider(
  "bootstrap takes --region in place of AWS_REGION for environment credentials",
  () =>
    Effect.gen(function* () {
      const { envFile, accountId, region } = yield* envFileWithCredentials({ withRegion: false });

      const result = yield* Aws.bootstrap({ envFile, region });
      expect(result.accountId).toBe(accountId);
      expect(result.region).toBe(region);
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);

test.provider(
  "an explicit --aws-profile wins over environment credentials",
  () =>
    Effect.gen(function* () {
      const { envFile } = yield* envFileWithCredentials({ withRegion: true });

      const exit = yield* Aws.bootstrap({
        envFile,
        profile: "alchemy-test-no-such-aws-profile",
      }).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(String(exit.cause)).toContain("alchemy-test-no-such-aws-profile");
      }
    }).pipe(Effect.scoped),
  { tags, timeout: 120_000 },
);

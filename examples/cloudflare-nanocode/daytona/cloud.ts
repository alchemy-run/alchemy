import * as CF from "@alchemy.run/cloudflare";
import { s3CredentialsPolicy } from "@alchemy.run/cloudflare/R2/S3CredentialsBinding";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
export const storage = Effect.gen(function* () {
  const bucket = yield* CF.R2.Bucket("Workspace");
  const token = yield* CF.ApiToken.AccountApiToken("VolumeKey", {
    policies: [
      Output.all(bucket.accountId, bucket.bucketName, bucket.jurisdiction).pipe(
        Output.map(([accountId, name, jurisdiction]) =>
          s3CredentialsPolicy(accountId, name, jurisdiction, "read-write"),
        ),
      ),
    ],
  });
  return { bucket, token };
});

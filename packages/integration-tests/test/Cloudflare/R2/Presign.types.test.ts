import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

// Checked by the workspace compiler: the presign inputs offer only the
// S3 fields R2 implements.
const typeCases = (bucket: Cloudflare.R2.Bucket) =>
  Effect.gen(function* () {
    const presignPut = yield* Cloudflare.R2.PresignPutObject(bucket);
    yield* presignPut({
      Key: "a.png",
      ContentType: "image/png",
      ContentLength: 1024,
      IfNoneMatch: "*",
      Metadata: { owner: "u1" },
      StorageClass: "STANDARD_IA",
      ChecksumSHA256: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
      SSECustomerAlgorithm: "AES256",
    });
    // @ts-expect-error R2 has no object ACLs.
    yield* presignPut({ Key: "a.png", ACL: "public-read" });
    // @ts-expect-error R2 has no object tags.
    yield* presignPut({ Key: "a.png", Tagging: "owner=u1" });
    // @ts-expect-error R2 has no Object Lock.
    yield* presignPut({ Key: "a.png", ObjectLockLegalHoldStatus: "ON" });
    // @ts-expect-error R2 has no KMS encryption.
    yield* presignPut({ Key: "a.png", ServerSideEncryption: "aws:kms" });
    // @ts-expect-error R2 stores STANDARD and STANDARD_IA only.
    yield* presignPut({ Key: "a.png", StorageClass: "GLACIER" });

    const presignGet = yield* Cloudflare.R2.PresignGetObject(bucket);
    yield* presignGet({
      Key: "a.png",
      Range: "bytes=0-99",
      ResponseContentDisposition: 'attachment; filename="a.png"',
    });
    // @ts-expect-error R2 keeps no object versions.
    yield* presignGet({ Key: "a.png", VersionId: "v1" });
  });

test.effect(
  "presign inputs offer only the S3 fields R2 implements",
  () =>
    Effect.sync(() => {
      expect(typeof typeCases).toBe("function");
    }),
  { tags: ["unit", "provider:cloudflare", "provider:cloudflare:r2", "local"] },
);

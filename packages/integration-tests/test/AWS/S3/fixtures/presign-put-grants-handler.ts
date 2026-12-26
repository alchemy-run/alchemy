import * as Lambda from "@alchemy.run/aws/Lambda";
import * as S3 from "@alchemy.run/aws/S3";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export class PresignPutGrantsTestFunction extends Lambda.Function<PresignPutGrantsTestFunction>()(
  "PresignPutGrantsTestFunction",
) {}

// Binds PresignPutObject twice: with the default grants, and with ACL and
// Object Lock opted in, so the test can read both off the role.
export default PresignPutGrantsTestFunction.make(
  { main: import.meta.url, functionUrl: true },
  Effect.gen(function* () {
    const plain = yield* S3.Bucket("PresignPutPlainBucket", { forceDestroy: true });
    const locked = yield* S3.Bucket("PresignPutLockedBucket", { forceDestroy: true });
    yield* S3.PresignPutObject(plain);
    yield* S3.PresignPutObject(locked, { acl: true, objectLock: true });
    const plainArn = yield* plain.bucketArn;
    const lockedArn = yield* locked.bucketArn;

    return {
      fetch: Effect.gen(function* () {
        return yield* HttpServerResponse.json({
          plainArn: yield* plainArn,
          lockedArn: yield* lockedArn,
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(S3.PresignPutObjectHttp)),
);

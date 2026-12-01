import * as AWS from "@alchemy.run/aws";
import * as Domain from "@alchemy.run/domain";
import * as DomainAWS from "@alchemy.run/domain/AWS";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/** The KMS HMAC key receipts are signed with. */
export const ReceiptMacKey = AWS.KMS.Key("ReceiptMacKey", {
  description: "alchemy Domain receipt key test",
  keySpec: "HMAC_256",
  keyUsage: "GENERATE_VERIFY_MAC",
  deletionWindow: "7 days",
});

export class DomainReceiptFunction extends AWS.Lambda.Function<AWS.Lambda.Function>()(
  "DomainReceiptFunction",
) {}

/** `GET /cases` signs a write with KMS and checks what each signature is accepted for. */
export default DomainReceiptFunction.make(
  {
    main: import.meta.url,
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    const kms = yield* Domain.ReceiptKey;
    const write = { stream: "Account/a-1", version: 3 };
    // The same write signed with a secret: a different key's signature.
    const secret = yield* Domain.ReceiptKey.pipe(
      Effect.provide(Domain.SecretReceiptKey(Redacted.make("receipt-handler-secret"))),
    );
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, route] = new URL(request.originalUrl).pathname.split("/");
        if (route !== "cases") return HttpServerResponse.text("Not Found", { status: 404 });
        const sig = yield* kms.sign(write);
        const foreign = yield* secret.sign(write);
        return yield* HttpServerResponse.json({
          signs: typeof sig === "string" && sig.length > 0,
          sameWrite: yield* kms.verify(write, sig),
          laterVersion: yield* kms.verify({ ...write, version: 4 }, sig),
          otherStream: yield* kms.verify({ ...write, stream: "Account/a-2" }, sig),
          otherKey: yield* kms.verify(write, foreign),
          notBase64: yield* kms.verify(write, "not a signature!"),
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      DomainAWS.KmsReceiptKey(ReceiptMacKey).pipe(
        Layer.provide(Layer.mergeAll(AWS.KMS.GenerateMacHttp, AWS.KMS.VerifyMacHttp)),
      ),
    ),
  ),
);

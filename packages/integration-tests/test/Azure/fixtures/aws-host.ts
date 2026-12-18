import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Azure from "@alchemy.run/azure";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import path from "pathe";

export const AwsHostAccount = Azure.Storage.StorageAccount("AwsHostAccount", {});

/** The container the Lambda writes to and reads back. */
export const AwsHostFiles = Effect.gen(function* () {
  const account = yield* AwsHostAccount;
  return yield* Azure.Storage.BlobContainer("AwsHostFiles", {
    storageAccount: account.storageAccountName,
  });
});

export class FederatedLambda extends Lambda.Function<Lambda.Function>()("AzureFederatedLambda") {}

/**
 * An AWS Lambda using an Azure blob container. It runs as an IAM role, so it
 * reaches Azure by exchanging its role's outbound-federation token for
 * Azure tokens, not with a client secret. Deployed from
 * {@link ../AzureBindings.test.ts}.
 */
export default FederatedLambda.make(
  {
    main: path.resolve(import.meta.dirname, "aws-host.ts"),
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    const files = yield* Azure.Storage.BlobContainerReadWrite(yield* AwsHostFiles);
    return {
      fetch: Effect.gen(function* () {
        yield* files.put("from-lambda", "hello from lambda", { contentType: "text/plain" });
        const blob = yield* files.get("from-lambda");
        return yield* HttpServerResponse.json({ text: blob?.text() });
      }).pipe(
        Effect.catchCause((cause) =>
          HttpServerResponse.json({ error: Cause.pretty(cause) }, { status: 500 }),
        ),
      ),
    };
  }).pipe(Effect.provide(Azure.Storage.BlobContainerReadWriteHttp)),
);

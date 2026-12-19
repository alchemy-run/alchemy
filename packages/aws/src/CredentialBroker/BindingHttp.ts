import * as Effect from "effect/Effect";
import * as AWSBindings from "../AWSBindings.ts";
import type { CredentialProvider } from "./CredentialProvider.ts";

/**
 * Shared scaffolding for the Credential Broker HTTP bindings.
 *
 * NOT exported from `index.ts`. Each `{Op}Http.ts` is a
 * `Layer.effect(Cap, makeCredentialProviderHttpBinding({ … }))`: the deploy
 * half grants `actions` on the bound provider's ARN, and the runtime half
 * injects that ARN as `credentialProviderArn` into every request.
 *
 * The broker reads the provider's Secrets Manager secrets with the caller's
 * own permissions: without `secretsmanager:GetSecretValue` on them the call
 * fails with `AccessDeniedException`. The grant is limited to the provider's
 * secrets, and to requests the broker makes (`aws:CalledVia`), so the host
 * can't read them directly.
 */
export const makeCredentialProviderHttpBinding = <
  I extends { credentialProviderArn: string },
  A,
  B,
  E,
  R,
>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.CredentialBroker.GetApiKey`. */
  tag: string;
  /** The distilled operation. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the bound provider. */
  actions: readonly `credentialbroker:${string}`[];
  /** Shapes the response handed to the caller, e.g. wraps a credential in `Redacted`. */
  map: (response: A) => B;
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (provider: CredentialProvider) {
      const CredentialProviderArn = yield* provider.credentialProviderArn;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${provider})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: [provider.credentialProviderArn],
            },
            {
              Effect: "Allow",
              Action: ["secretsmanager:GetSecretValue"],
              Resource: provider.secretArns,
              Condition: {
                "ForAnyValue:StringEquals": {
                  "aws:CalledVia": ["credentialbroker.amazonaws.com"],
                },
              },
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${provider.LogicalId})`)(function* (
        request?: Omit<I, "credentialProviderArn">,
      ) {
        const credentialProviderArn = yield* CredentialProviderArn;
        return options.map(yield* op({ ...request, credentialProviderArn } as I));
      });
    });
  });

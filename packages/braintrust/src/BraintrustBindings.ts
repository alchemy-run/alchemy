/**
 * How Braintrust bindings reach Braintrust from any host.
 *
 * Braintrust signs no workload identity (no OIDC tokens, no federation), so
 * each host gets its own: a `Braintrust.ServiceAccount` and a
 * `Braintrust.ServiceToken` for it, created at deploy in the host's
 * namespace. Each binding adds the permissions it needs, on the object it
 * binds, to the host's grants: one ACL per distinct grant once the bound
 * objects' ids are known. A deploy that drops a binding revokes the ACLs the
 * grants created for it and no other binding asks for; ACLs added to the
 * account some other way are left alone. Every binding on a host shares the
 * account and token.
 * Destroying the host revokes the token and removes the account and its
 * grants. The deployer's credentials never reach a host.
 *
 * The token is bound into the host as `BRAINTRUST_API_KEY`, still
 * `Redacted`, with the deployer's API URL as `BRAINTRUST_API_URL`. Inside
 * the host every call provides `Credentials` from them, so nothing reads
 * `process.env`. Without a host (a script) nothing is created, and calls use
 * the ambient credentials.
 *
 * Creating the token needs a deployer signed in with a service token
 * (`bt-st-…`); Braintrust refuses to create service tokens with a user API
 * key. Braintrust also refuses a token that outlives the deployer's, so a
 * host's token expires with an expiring deployer token and nothing renews
 * it: deploy hosts with a service token that doesn't expire. Reading a host's
 * grants lists the organization's ACLs, which needs the deployer to hold
 * `read_acls` on the organization.
 */
import * as aclsApi from "@distilled.cloud/braintrust/acls";
import {
  check,
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/braintrust/Credentials";
import { orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Binding from "alchemy/Binding";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { HostGrants } from "./internal/HostGrants.ts";
import { ServiceAccount } from "./ServiceAccount.ts";
import { ServiceToken } from "./ServiceToken.ts";

/** One permission a binding needs on the object it binds. */
export interface Grant {
  readonly objectType: aclsApi.AclObjectType;
  readonly permission: aclsApi.Permission;
  /** Limits the grant to objects of this type inside the bound object. */
  readonly restrictObjectType?: aclsApi.AclObjectType;
}

export interface BraintrustAuth {
  /** Runs a distilled call with the host's token and an HTTP client. */
  readonly authorize: <A, E>(
    effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E, RuntimeContext>;
  /** Runs a streaming distilled call with the host's token and an HTTP client. */
  readonly authorizeStream: <A, E>(
    stream: Stream.Stream<A, E, Credentials | HttpClient.HttpClient>,
  ) => Stream.Stream<A, E, RuntimeContext>;
}

/**
 * Grants the host's service account `grants` on `objectId`, labelled
 * `<binding>(<target>)`, and returns an `authorize` that runs calls with the
 * host's token. Grants of the same permission on the same object, from any
 * binding, are one ACL.
 */
export const bindBraintrust = Effect.fn("Braintrust.bind")(function* (
  binding: string,
  target: { readonly LogicalId: string },
  objectId: Output.Output<string>,
  grants: ReadonlyArray<Grant>,
) {
  let apiKey: Output.Output<Redacted.Redacted<string>, never> = Output.literal(Redacted.make(""));
  let apiBaseUrl = DEFAULT_API_BASE_URL;
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const credentials = yield* Effect.serviceOption(Credentials);
    const host = yield* Binding.Host;
    if (host === undefined) {
      const ambient = Layer.mergeAll(
        Option.isSome(credentials)
          ? Layer.succeed(Credentials, credentials.value)
          : Layer.effect(
              Credentials,
              // The env layer fails when it is built, and `authorize` is typed
              // as adding no failure, so a missing key dies.
              Credentials.pipe(
                Effect.provide(CredentialsFromEnv),
                orDieCredentialsUnavailable("Braintrust"),
              ),
            ),
        FetchHttpClient.layer,
      );
      return {
        authorize: (effect) => effect.pipe(Effect.provide(ambient)),
        authorizeStream: (stream) => stream.pipe(Stream.provide(ambient)),
      } satisfies BraintrustAuth;
    }
    // Yielding the resource classes erases their `Providers` requirement;
    // the stack satisfies it at plan time.
    const makeAccount = yield* ServiceAccount;
    const makeToken = yield* ServiceToken;
    const makeGrants = yield* HostGrants;
    const token = yield* Namespace.push(
      host.LogicalId,
      Effect.gen(function* () {
        const account = yield* makeAccount("BraintrustServiceAccount", {});
        const hostGrants = yield* makeGrants("BraintrustGrants", {
          serviceAccountId: account.serviceAccountId,
        });
        yield* hostGrants.bind`${binding}(${target})`({
          grants: grants.map((grant) => ({ ...grant, objectId })),
        });
        // Through the grants, so the host gets its token once they exist.
        return yield* makeToken("BraintrustServiceToken", {
          serviceAccountId: hostGrants.serviceAccountId,
        });
      }),
    );
    apiKey = token.key as Output.Output<Redacted.Redacted<string>, never>;
    if (Option.isSome(credentials)) {
      apiBaseUrl = (yield* credentials.value).apiBaseUrl;
    }
  }
  const key = yield* Output.named(apiKey, "BRAINTRUST_API_KEY").asEffect();
  const url = yield* Output.named(Output.literal(apiBaseUrl), "BRAINTRUST_API_URL").asEffect();
  const services = Layer.mergeAll(
    Layer.succeed(
      Credentials,
      Effect.all([key, url]).pipe(
        Effect.flatMap(([apiKey, apiBaseUrl]) =>
          check({ apiKey, apiBaseUrl: apiBaseUrl || undefined }),
        ),
        // `Credentials` has no error channel. The deploy already checked the
        // bound URL, so in the host this dies only if a bound value is missing.
        orDieCredentialsUnavailable("Braintrust"),
      ),
    ),
    FetchHttpClient.layer,
  );
  return {
    authorize: (effect) => effect.pipe(Effect.provide(services)),
    authorizeStream: (stream) => stream.pipe(Stream.provide(services)),
  } satisfies BraintrustAuth;
});

/**
 * The impl of a binding on one Braintrust object: grants `grants` on the
 * object `id(target)` names, and builds the client over the object's id.
 * Each `<Op>Http.ts` is a `Layer.succeed(Cap, makeHttpBinding({ … }))`.
 */
export const makeHttpBinding =
  <Target extends { readonly LogicalId: string }, Client>(options: {
    /** The capability's id, e.g. `Braintrust.WriteDataset`. */
    readonly binding: string;
    /** The bound object's id, e.g. `experiment.experimentId`. */
    readonly id: (target: Target) => Output.Output<string>;
    readonly grants: ReadonlyArray<Grant>;
    readonly client: (auth: BraintrustAuth, id: Effect.Effect<string>) => Client;
  }) =>
  (target: Target) =>
    Effect.gen(function* () {
      const objectId = options.id(target);
      const auth = yield* bindBraintrust(options.binding, target, objectId, options.grants);
      const id: Effect.Effect<string> = yield* (
        objectId as Output.Output<string, never>
      ).asEffect();
      return options.client(auth, id);
    });

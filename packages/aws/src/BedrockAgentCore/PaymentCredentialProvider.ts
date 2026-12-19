import { createHash } from "node:crypto";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  readAgentCoreTags,
  retryWhileConflict,
  syncAgentCoreTags,
} from "./internal.ts";

export interface PaymentCredentialProviderProps {
  /**
   * Name of the credential provider. Letters, digits, `-` and `.` only: a
   * payment connector refuses a provider whose name has an underscore. If
   * omitted, a deterministic physical name is generated. Changing it
   * replaces the provider.
   */
  name?: string;
  /**
   * Whose credentials these are: `CoinbaseCDP`, `StripePrivy`, `Stripe`,
   * `PayPal` or `AmazonPay`.
   */
  credentialProviderVendor: control.PaymentCredentialProviderVendorType;
  /**
   * The vendor's credentials, passed through to the AgentCore API
   * unchanged: one of `coinbaseCdpConfiguration`,
   * `stripePrivyConfiguration`, `stripeConfiguration`,
   * `payPalConfiguration` or `amazonPayConfiguration`. Give each secret as
   * a `Redacted`, so it stays out of logs and state.
   */
  providerConfigurationInput: control.PaymentProviderConfigurationInput;
  /**
   * Tags to apply to the credential provider.
   */
  tags?: Record<string, string>;
}

export interface PaymentCredentialProvider extends Resource<
  "AWS.BedrockAgentCore.PaymentCredentialProvider",
  PaymentCredentialProviderProps,
  {
    /**
     * Name of the credential provider.
     */
    name: string;
    /**
     * The ARN of the credential provider, which a payment connector names.
     */
    credentialProviderArn: string;
    /**
     * Whose credentials these are.
     */
    credentialProviderVendor: string;
    /**
     * A hash of the configuration last stored, so a changed secret is
     * stored again. `undefined` for a provider this stack did not store.
     */
    configHash: string | undefined;
  },
  never,
  undefined,
  PaymentCredentialProviderLookup
> {}

/**
 * Props for {@link PaymentCredentialProvider.lookup}: find a credential
 * provider this stack doesn't manage, in the ambient account and region.
 */
export interface PaymentCredentialProviderLookup {
  /** The name of the existing credential provider. */
  name: string;
}

/**
 * A payment credential provider of Amazon Bedrock AgentCore: a payment
 * vendor's credentials, kept by AgentCore Identity for a payment connector
 * to pay with.
 *
 * The secrets are kept in the service's vault: an agent that pays through
 * a connector never holds them.
 *
 * ### Keeping a vendor's credentials
 * **Example:** Stripe credentials read from the deploy's configuration
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const stripe = yield* AWS.BedrockAgentCore.PaymentCredentialProvider("Stripe", {
 *   credentialProviderVendor: "Stripe",
 *   providerConfigurationInput,
 * });
 * ```
 *
 * @resource
 */
export const PaymentCredentialProvider = Resource<PaymentCredentialProvider>(
  "AWS.BedrockAgentCore.PaymentCredentialProvider",
);

/** `value` with every secret in it in the clear, so a changed secret changes its hash. */
const revealed = (value: unknown): unknown =>
  Redacted.isRedacted(value)
    ? Redacted.value(value)
    : Array.isArray(value)
      ? value.map(revealed)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, each]) => [key, revealed(each)]),
          )
        : value;

export const PaymentCredentialProviderProvider = () =>
  Provider.effect(
    PaymentCredentialProvider,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<PaymentCredentialProviderProps, "name">,
      ) {
        // A payment connector names the provider by ARN, and takes no underscore in it.
        return props.name ?? (yield* createAgentCoreName(id)).replaceAll("_", "-");
      });

      const getOrUndefined = Effect.fn(function* (name: string) {
        return yield* control
          .getPaymentCredentialProvider({ name })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const hashOf = (
        props: Pick<
          PaymentCredentialProviderProps,
          "credentialProviderVendor" | "providerConfigurationInput"
        >,
      ) =>
        Effect.sync(() =>
          createHash("sha256")
            .update(
              JSON.stringify(
                revealed([props.credentialProviderVendor, props.providerConfigurationInput]),
              ),
            )
            .digest("hex"),
        );

      const toAttributes = (
        found: control.GetPaymentCredentialProviderResponse,
        configHash: string | undefined,
      ) => ({
        name: found.name,
        credentialProviderArn: found.credentialProviderArn,
        credentialProviderVendor: found.credentialProviderVendor as string,
        configHash,
      });

      return {
        stables: ["name", "credentialProviderArn"],

        list: () =>
          control.listPaymentCredentialProviders.pages({}).pipe(
            Stream.runCollect,
            Effect.flatMap((pages) =>
              Effect.forEach(
                Array.from(pages).flatMap((page) => page.credentialProviders ?? []),
                (each) => getOrUndefined(each.name),
                { concurrency: 5 },
              ),
            ),
            Effect.map((found) =>
              found.flatMap((each) => (each === undefined ? [] : [toAttributes(each, undefined)])),
            ),
          ),

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (news.name !== undefined && news.name !== name) {
            return { action: "replace" } as const;
          }
          if ((yield* hashOf(news)) !== output?.configHash) {
            return { action: "update" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ name }) {
          const found = yield* getOrUndefined(name);
          return found === undefined ? undefined : toAttributes(found, undefined);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const found = yield* getOrUndefined(output?.name ?? (yield* createName(id, olds ?? {})));
          if (found === undefined) return undefined;
          const attrs = toAttributes(found, output?.configHash);
          const tags = yield* readAgentCoreTags(found.credentialProviderArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };
          const hash = yield* hashOf(props);

          // 1. OBSERVE
          let found = yield* getOrUndefined(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          let stored = found !== undefined && output?.configHash === hash;
          if (found === undefined) {
            const created = yield* control
              .createPaymentCredentialProvider({
                name,
                credentialProviderVendor: props.credentialProviderVendor,
                providerConfigurationInput: props.providerConfigurationInput,
                tags: desiredTags,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            stored = created !== undefined;
            found = yield* getOrUndefined(name);
          }
          if (found === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `payment credential provider '${name}' was neither created nor found`,
            });
          }

          // 3. SYNC — the service never gives the secret back, so a
          // configuration that is not known to be the one stored is stored again.
          if (!stored) {
            yield* control
              .updatePaymentCredentialProvider({
                name,
                credentialProviderVendor: props.credentialProviderVendor,
                providerConfigurationInput: props.providerConfigurationInput,
              })
              .pipe(retryWhileConflict);
            found = (yield* getOrUndefined(name)) ?? found;
          }
          yield* syncAgentCoreTags(found.credentialProviderArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(found.credentialProviderArn);
          return toAttributes(found, hash);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deletePaymentCredentialProvider({ name: output.name })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
        }),
      };
    }),
  );

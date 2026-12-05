import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  holds,
  retryWhileConflict,
} from "./internal.ts";

export interface PaymentConnectorProps {
  /**
   * The id of the payment manager the connector belongs to. Changing it
   * replaces the connector.
   */
  paymentManagerId: string;
  /**
   * Name of the connector. If omitted, a deterministic physical name is
   * generated. Changing it replaces the connector.
   */
  name?: string;
  /**
   * A description of the connector.
   */
  description?: string;
  /**
   * The payment provider the connector pays through: `CoinbaseCDP`,
   * `StripePrivy`, `Stripe`, `PayPal`, `AmazonPay` or `AwsBilling`.
   */
  type: control.PaymentConnectorType;
  /**
   * The provider's credentials, each an
   * `AWS.BedrockAgentCore.PaymentCredentialProvider` by ARN, passed
   * through to the AgentCore API unchanged. Leave it out for `AwsBilling`,
   * which pays as the account's AWS Marketplace service-linked role. The
   * account needs that role first: `aws iam create-service-linked-role
   * --aws-service-name agentcore-payments.marketplace.amazonaws.com`.
   */
  credentialProviderConfigurations?: control.CredentialsProviderConfiguration[];
  /**
   * Whether the provider's account is one you made (`MANUAL`) or one the
   * service makes (`QUICK_CREATE`). Changing it replaces the connector.
   */
  provisionMode?: control.PaymentConnectorProvisionMode;
}

export interface PaymentConnector extends Resource<
  "AWS.BedrockAgentCore.PaymentConnector",
  PaymentConnectorProps,
  {
    /**
     * The unique identifier of the connector.
     */
    paymentConnectorId: string;
    /**
     * The id of the payment manager the connector belongs to.
     */
    paymentManagerId: string;
    /**
     * Name of the connector.
     */
    name: string;
    /**
     * Current status of the connector (e.g. `READY`).
     */
    status: string;
  },
  never,
  undefined,
  PaymentConnectorLookup
> {}

/**
 * Props for {@link PaymentConnector.lookup}: find a connector this stack
 * doesn't manage, in the ambient account and region.
 */
export interface PaymentConnectorLookup {
  /** The id of the payment manager the existing connector belongs to. */
  paymentManagerId: string;
  /** The id of the existing connector. */
  paymentConnectorId: string;
}

/**
 * A payment connector of Amazon Bedrock AgentCore: one payment provider a
 * payment manager's agents pay through.
 *
 * ### Declaring a connector
 * **Example:** A provider's account behind a payment manager
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const connector = yield* AWS.BedrockAgentCore.PaymentConnector("Wallet", {
 *   paymentManagerId: payments.paymentManagerId,
 *   type: "CoinbaseCDP",
 *   credentialProviderConfigurations: [
 *     { coinbaseCDP: { credentialProviderArn: coinbase.credentialProviderArn } },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const PaymentConnector = Resource<PaymentConnector>("AWS.BedrockAgentCore.PaymentConnector");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const PaymentConnectorProvider = () =>
  Provider.effect(
    PaymentConnector,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<PaymentConnectorProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (
        paymentManagerId: string,
        paymentConnectorId: string,
      ) {
        return yield* control
          .getPaymentConnector({ paymentManagerId, paymentConnectorId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (paymentManagerId: string, name: string) {
        const pages = yield* control.listPaymentConnectors
          .pages({ paymentManagerId })
          .pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.paymentConnectors ?? [])
          .find((each) => each.name === name && each.status !== "DELETING");
        return summary === undefined
          ? undefined
          : yield* getOrUndefined(paymentManagerId, summary.paymentConnectorId);
      });

      const waitForSettled = Effect.fn(function* (
        paymentManagerId: string,
        paymentConnectorId: string,
      ) {
        return yield* getOrUndefined(paymentManagerId, paymentConnectorId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (connector) => connector === undefined || !TRANSIENT.has(connector.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (
        paymentManagerId: string,
        connector: control.GetPaymentConnectorResponse,
      ) => ({
        paymentConnectorId: connector.paymentConnectorId,
        paymentManagerId,
        name: connector.name,
        status: connector.status as string,
      });

      return {
        stables: ["paymentConnectorId", "paymentManagerId", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            news.paymentManagerId !== (output?.paymentManagerId ?? olds.paymentManagerId) ||
            (news.provisionMode ?? undefined) !== (olds.provisionMode ?? undefined)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ paymentManagerId, paymentConnectorId }) {
          const connector = yield* getOrUndefined(paymentManagerId, paymentConnectorId);
          return connector === undefined || connector.status === "DELETING"
            ? undefined
            : toAttributes(paymentManagerId, connector);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const paymentManagerId = output?.paymentManagerId ?? olds?.paymentManagerId;
          if (paymentManagerId === undefined) return undefined;
          const connector = output?.paymentConnectorId
            ? yield* getOrUndefined(paymentManagerId, output.paymentConnectorId)
            : yield* findByName(paymentManagerId, yield* createName(id, olds ?? {}));
          return connector === undefined || connector.status === "DELETING"
            ? undefined
            : toAttributes(paymentManagerId, connector);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const paymentManagerId = props.paymentManagerId;

          // 1. OBSERVE
          let connector = output?.paymentConnectorId
            ? yield* getOrUndefined(paymentManagerId, output.paymentConnectorId)
            : undefined;
          if (connector === undefined) connector = yield* findByName(paymentManagerId, name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (connector === undefined) {
            const created = yield* control
              .createPaymentConnector({
                paymentManagerId,
                name,
                description: props.description,
                type: props.type,
                credentialProviderConfigurations: props.credentialProviderConfigurations,
                provisionMode: props.provisionMode,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            connector =
              created === undefined
                ? yield* findByName(paymentManagerId, name)
                : yield* getOrUndefined(paymentManagerId, created.paymentConnectorId);
          }
          if (connector === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `payment connector '${name}' was neither created nor found`,
            });
          }
          connector =
            (yield* waitForSettled(paymentManagerId, connector.paymentConnectorId)) ?? connector;

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            (connector.description ?? undefined) !== props.description ||
            connector.type !== props.type ||
            (props.credentialProviderConfigurations !== undefined &&
              !holds(
                connector.credentialProviderConfigurations,
                props.credentialProviderConfigurations,
              ));
          if (drifted) {
            yield* control
              .updatePaymentConnector({
                paymentManagerId,
                paymentConnectorId: connector.paymentConnectorId,
                description: props.description,
                type: props.type,
                credentialProviderConfigurations: props.credentialProviderConfigurations,
              })
              .pipe(retryWhileConflict);
            connector =
              (yield* waitForSettled(paymentManagerId, connector.paymentConnectorId)) ?? connector;
          }

          // 4. RETURN fresh attributes.
          yield* session.note(connector.paymentConnectorId);
          return toAttributes(paymentManagerId, connector);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deletePaymentConnector({
              paymentManagerId: output.paymentManagerId,
              paymentConnectorId: output.paymentConnectorId,
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          // The payment manager cannot be deleted while a connector of it remains.
          yield* getOrUndefined(output.paymentManagerId, output.paymentConnectorId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (connector) => connector === undefined,
              times: 40,
            }),
          );
        }),
      };
    }),
  );

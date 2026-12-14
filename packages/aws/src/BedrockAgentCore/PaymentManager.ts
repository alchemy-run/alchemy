import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createPaymentManagerName,
  readAgentCoreTags,
  retryWhileConflict,
  retryWhileValidation,
  syncAgentCoreTags,
} from "./internal.ts";

export interface PaymentManagerProps {
  /**
   * Name of the payment manager. Must match `[a-zA-Z][a-zA-Z0-9]{0,47}`
   * (letters and digits only). If omitted, a deterministic physical name is
   * generated from the app, stage, and logical ID. Changing the name triggers
   * a replacement.
   */
  name?: string;
  /**
   * A description of the payment manager.
   */
  description?: string;
  /**
   * The ARN of the IAM role the payment manager assumes to reach its payment
   * connectors' credentials. The role must trust
   * `bedrock-agentcore.amazonaws.com` and allow the workload identity actions
   * (`bedrock-agentcore:CreateWorkloadIdentity`, `GetWorkloadIdentity`,
   * `UpdateWorkloadIdentity`, `DeleteWorkloadIdentity`, `TagResource`,
   * `UntagResource`): AgentCore creates the manager's workload identity as
   * this role, and creation fails with `AccessDeniedException` without them.
   */
  roleArn: string;
  /**
   * How callers of the payment data plane (payment intents, sessions,
   * instruments) are authorized: `AWS_IAM` (SigV4) or `CUSTOM_JWT`, which
   * requires `authorizerConfiguration`.
   * @default "AWS_IAM"
   */
  authorizerType?: control.PaymentsAuthorizerType;
  /**
   * JWT authorizer settings (discovery URL, allowed audiences and clients).
   * Required when `authorizerType` is `CUSTOM_JWT`.
   */
  authorizerConfiguration?: control.AuthorizerConfiguration;
  /**
   * The ARN of a KMS key used to encrypt the payment manager's data.
   */
  kmsKeyArn?: string;
  /**
   * Tags to apply to the payment manager. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface PaymentManager extends Resource<
  "AWS.BedrockAgentCore.PaymentManager",
  PaymentManagerProps,
  {
    /**
     * The unique identifier of the payment manager.
     */
    paymentManagerId: string;
    /**
     * The ARN of the payment manager. Every payment intent operation is
     * addressed to it.
     */
    paymentManagerArn: string;
    /**
     * Name of the payment manager.
     */
    name: string;
    /**
     * Current status of the payment manager (e.g. `READY`).
     */
    status: string;
    /**
     * The ARN of the workload identity AgentCore created for the payment
     * manager, when one exists.
     */
    workloadIdentityArn: string | undefined;
  },
  never,
  undefined,
  PaymentManagerLookup
> {}

/**
 * Props for {@link PaymentManager.lookup}: find a payment manager this stack
 * doesn't manage, in the ambient account and region.
 */
export interface PaymentManagerLookup {
  /** The id of the existing payment manager. */
  paymentManagerId: string;
}

/**
 * An Amazon Bedrock AgentCore payment manager — the top-level resource an
 * agent pays through. It owns the payment connectors (Stripe, PayPal, Amazon
 * Pay, …) and every payment intent an agent opens on a buyer's behalf.
 *
 * A payment manager on its own moves no money. A payment needs a payment
 * connector on the manager, which is set up with the payment provider's own
 * credentials, and the buyer's approval of each payment intent.
 *
 * ### Creating a Payment Manager
 * **Example:** Payment manager authorized with IAM
 * ```typescript
 * import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
 * import { Role } from "@alchemy.run/aws/IAM/Role";
 *
 * const role = yield* Role("PaymentsRole", {
 *   assumeRolePolicyDocument: {
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: { Service: "bedrock-agentcore.amazonaws.com" },
 *         Action: ["sts:AssumeRole"],
 *       },
 *     ],
 *   },
 *   // AgentCore creates the manager's workload identity as this role
 *   inlinePolicies: {
 *     "workload-identity": {
 *       Version: "2012-10-17",
 *       Statement: [
 *         {
 *           Effect: "Allow",
 *           Action: [
 *             "bedrock-agentcore:CreateWorkloadIdentity",
 *             "bedrock-agentcore:GetWorkloadIdentity",
 *             "bedrock-agentcore:UpdateWorkloadIdentity",
 *             "bedrock-agentcore:DeleteWorkloadIdentity",
 *             "bedrock-agentcore:TagResource",
 *             "bedrock-agentcore:UntagResource",
 *           ],
 *           Resource: ["*"],
 *         },
 *       ],
 *     },
 *   },
 * });
 *
 * const payments = yield* AgentCore.PaymentManager("Payments", {
 *   roleArn: role.roleArn,
 * });
 * ```
 *
 * **Example:** Payment manager authorized with a JWT issuer
 * ```typescript
 * const payments = yield* AgentCore.PaymentManager("Payments", {
 *   roleArn: role.roleArn,
 *   authorizerType: "CUSTOM_JWT",
 *   authorizerConfiguration: {
 *     customJWTAuthorizer: {
 *       discoveryUrl: "https://auth.example.com/.well-known/openid-configuration",
 *       allowedAudience: ["payments"],
 *     },
 *   },
 * });
 * ```
 *
 * ### Paying on a Buyer's Behalf
 * A payment intent records what the buyer is paying for. The buyer approves
 * it at a URL the agent hands them, and only then can the agent initiate,
 * authorize and capture it.
 *
 * **Example:** Open a payment intent and ask the buyer to approve it
 * ```typescript
 * // init
 * const createPaymentIntent = yield* AgentCore.CreatePaymentIntent(payments);
 * const createBuyerApprovalUrl = yield* AgentCore.CreateBuyerApprovalUrl(payments);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const { paymentIntent } = yield* createPaymentIntent({
 *       userId: "user-1",
 *       paymentConnectorId,
 *       captureStrategy: "FUTURE",
 *       checkoutDetails: {
 *         merchant: { name: "Acme Books" },
 *         totalAmount: { value: "24.99", currency: "USD" },
 *       },
 *     });
 *     const approval = yield* createBuyerApprovalUrl({
 *       userId: "user-1",
 *       paymentIntentId: paymentIntent.paymentIntentId,
 *       parentOrigin: "https://shop.example.com",
 *     });
 *     return HttpServerResponse.json({
 *       paymentIntentId: paymentIntent.paymentIntentId,
 *       approvalUrl: Redacted.value(approval.buyerApprovalUrl),
 *     });
 *   }),
 * };
 * ```
 *
 * ### Looking up an existing payment manager
 * `PaymentManager.lookup` references a payment manager Alchemy doesn't manage
 * (created in the console or by another stack), found by `paymentManagerId`.
 * It is read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing payment manager
 * ```typescript
 * const existing = AWS.BedrockAgentCore.PaymentManager.lookup({
 *   paymentManagerId: "...",
 * });
 * ```
 *
 * @resource
 */
export const PaymentManager = Resource<PaymentManager>("AWS.BedrockAgentCore.PaymentManager");

/** Statuses indicating an in-flight transition to wait out. */
const PAYMENT_MANAGER_TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const PaymentManagerProvider = () =>
  Provider.effect(
    PaymentManager,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<PaymentManagerProps, "name">,
      ) {
        return props.name ?? (yield* createPaymentManagerName(id));
      });

      const getPaymentManagerOrUndefined = Effect.fn(function* (paymentManagerId: string) {
        return yield* control
          .getPaymentManager({ paymentManagerId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listPaymentManagers.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.paymentManagers ?? [])
          .find((s) => s.name === name && s.status !== "DELETING");
        return summary === undefined
          ? undefined
          : yield* getPaymentManagerOrUndefined(summary.paymentManagerId);
      });

      const waitForSettled = Effect.fn(function* (paymentManagerId: string) {
        return yield* getPaymentManagerOrUndefined(paymentManagerId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("5 seconds"),
            until: (m) => m === undefined || !PAYMENT_MANAGER_TRANSIENT.has(m.status),
            times: 36,
          }),
        );
      });

      const toAttributes = (manager: control.GetPaymentManagerResponse) => ({
        paymentManagerId: manager.paymentManagerId,
        paymentManagerArn: manager.paymentManagerArn,
        name: manager.name,
        status: manager.status,
        workloadIdentityArn: manager.workloadIdentityDetails?.workloadIdentityArn,
      });

      return PaymentManager.Provider.of({
        stables: ["paymentManagerId", "paymentManagerArn", "name"],

        list: () =>
          Effect.gen(function* () {
            const pages = yield* control.listPaymentManagers.pages({}).pipe(Stream.runCollect);
            const summaries = Array.from(pages).flatMap((page) => page.paymentManagers ?? []);
            const hydrated = yield* Effect.forEach(
              summaries,
              (s) =>
                s.status === "DELETING"
                  ? Effect.undefined
                  : getPaymentManagerOrUndefined(s.paymentManagerId),
              { concurrency: 5 },
            );
            return hydrated.filter((m) => m !== undefined).map(toAttributes);
          }),

        lookup: Effect.fn(function* ({ paymentManagerId }) {
          const manager = yield* getPaymentManagerOrUndefined(paymentManagerId);
          if (manager === undefined || manager.status === "DELETING") {
            return undefined;
          }
          const attrs = toAttributes(manager);
          return attrs;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const manager = output?.paymentManagerId
            ? yield* getPaymentManagerOrUndefined(output.paymentManagerId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (manager === undefined || manager.status === "DELETING") {
            return undefined;
          }
          const attrs = toAttributes(manager);
          const tags = yield* readAgentCoreTags(manager.paymentManagerArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        diff: Effect.fn(function* ({ id, news, olds }) {
          if (!isResolved(news)) return undefined;
          const oldName = yield* createName(id, olds ?? {});
          const newName = yield* createName(id, news ?? {});
          if (oldName !== newName) {
            return { action: "replace" } as const;
          }
          // description, role, authorizer, KMS key and tags converge via update.
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.name ?? (yield* createName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };
          const authorizerType = news.authorizerType ?? "AWS_IAM";

          // 1. OBSERVE — cloud state is authoritative; output is an id cache.
          let manager = output?.paymentManagerId
            ? yield* getPaymentManagerOrUndefined(output.paymentManagerId)
            : undefined;
          if (manager === undefined) {
            manager = yield* findByName(name);
          }

          // 2. ENSURE — a freshly created IAM role is not instantly assumable
          // by the AgentCore service principal, so ride out the transient
          // ValidationException; tolerate the name-exists conflict race.
          if (manager === undefined) {
            const createdId = yield* control
              .createPaymentManager({
                name,
                description: news.description,
                roleArn: news.roleArn,
                authorizerType,
                authorizerConfiguration: news.authorizerConfiguration,
                kmsKeyArn: news.kmsKeyArn,
                tags: desiredTags,
              })
              .pipe(
                retryWhileValidation,
                // AgentCore creates the workload identity as `roleArn`, and a
                // role policy attached moments ago is denied until IAM has
                // propagated it.
                Effect.retry({
                  while: (e) => e._tag === "AccessDeniedException",
                  schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(8)]),
                }),
                Effect.map((created) => created.paymentManagerId),
                // A conflict is either the name-exists race, which resolves to
                // the existing manager, or another payment manager operation
                // still in flight in the account, which is retried.
                Effect.catchTag("ConflictException", (conflict) =>
                  findByName(name).pipe(
                    Effect.flatMap((existing) =>
                      existing === undefined
                        ? Effect.fail(conflict)
                        : Effect.succeed(existing.paymentManagerId),
                    ),
                  ),
                ),
                retryWhileConflict,
              );
            manager = yield* getPaymentManagerOrUndefined(createdId);
          }
          if (manager === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `payment manager '${name}' was neither created nor found`,
            });
          }

          manager = (yield* waitForSettled(manager.paymentManagerId)) ?? manager;
          if (manager.status === "CREATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `payment manager '${name}' failed to create`,
            });
          }

          // 3. SYNC — converge mutable settings from OBSERVED state.
          const drifted =
            (manager.description ?? undefined) !== (news.description ?? manager.description) ||
            manager.roleArn !== news.roleArn ||
            manager.authorizerType !== authorizerType ||
            (manager.kmsKeyArn ?? undefined) !== (news.kmsKeyArn ?? manager.kmsKeyArn) ||
            JSON.stringify(manager.authorizerConfiguration ?? null) !==
              JSON.stringify(
                news.authorizerConfiguration ?? manager.authorizerConfiguration ?? null,
              );
          if (drifted) {
            yield* control
              .updatePaymentManager({
                paymentManagerId: manager.paymentManagerId,
                description: news.description,
                roleArn: news.roleArn,
                authorizerType,
                authorizerConfiguration: news.authorizerConfiguration,
                kmsKeyArn: news.kmsKeyArn,
              })
              .pipe(retryWhileConflict);
            manager = (yield* waitForSettled(manager.paymentManagerId)) ?? manager;
            if (manager.status === "UPDATE_FAILED") {
              return yield* new AgentCoreProvisioningFailed({
                message: `payment manager '${name}' failed to update`,
              });
            }
          }

          // 3b. SYNC TAGS against observed cloud tags.
          yield* syncAgentCoreTags(manager.paymentManagerArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(manager.paymentManagerId);
          return toAttributes(manager);
        }),

        // AgentCore removes the manager's workload identity itself: it is
        // linked to the service and the caller can't delete it.
        // A payment manager that still has connectors rejects deletion with a
        // ConflictException until they are gone. Deletion is asynchronous, so
        // wait until the manager is fully gone before returning.
        delete: Effect.fn(function* ({ output }) {
          yield* control.deletePaymentManager({ paymentManagerId: output.paymentManagerId }).pipe(
            retryWhileConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
          yield* control.getPaymentManager({ paymentManagerId: output.paymentManagerId }).pipe(
            Effect.map((m) => m.status as string),
            Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("GONE" as string)),
            Effect.repeat({
              schedule: Schedule.fixed("5 seconds"),
              until: (status) => status === "GONE",
              times: 24,
            }),
          );
        }),
      });
    }),
  );

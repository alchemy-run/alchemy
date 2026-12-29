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
  createAgentCoreName,
  holds,
  readAgentCoreTags,
  retryWhileConflict,
  retryWhileValidation,
  syncAgentCoreTags,
} from "./internal.ts";

export interface ConsentPortalProps {
  /**
   * Name of the portal. If omitted, a deterministic physical name is
   * generated. Changing it replaces the portal.
   */
  name?: string;
  /**
   * A description of the portal.
   */
  description?: string;
  /**
   * The ARN of the role the portal acts with. Must trust
   * `bedrock-agentcore.amazonaws.com`.
   */
  executionRoleArn: string;
  /**
   * How a person signs in to the portal: the OAuth2 credential provider of
   * your identity provider, the scopes to ask it for, and the audience.
   */
  idpConfig: control.ConsentPortalIdpConfig;
  /**
   * What the portal collects consent for: gateways, each by its id. A
   * gateway must sign its callers in with a public identity provider
   * (`authorizerType: "CUSTOM_JWT"`). Changing them replaces the portal.
   */
  sources: control.ConsentPortalSource[];
  /**
   * Tags to apply to the portal.
   */
  tags?: Record<string, string>;
}

export interface ConsentPortal extends Resource<
  "AWS.BedrockAgentCore.ConsentPortal",
  ConsentPortalProps,
  {
    /**
     * The unique identifier of the portal.
     */
    consentPortalId: string;
    /**
     * The ARN of the portal.
     */
    consentPortalArn: string;
    /**
     * Name of the portal.
     */
    name: string;
    /**
     * The URL a person opens to connect their accounts.
     */
    portalUrl: string | undefined;
    /**
     * Current status of the portal (e.g. `ACTIVE`).
     */
    status: string;
  },
  never,
  undefined,
  ConsentPortalLookup
> {}

/**
 * Props for {@link ConsentPortal.lookup}: find a portal this stack doesn't
 * manage, in the ambient account and region.
 */
export interface ConsentPortalLookup {
  /** The id of the existing portal. */
  consentPortalId: string;
}

/**
 * A consent portal of Amazon Bedrock AgentCore: a hosted page where a
 * person connects their own accounts, so an agent can act for them through
 * a gateway.
 *
 * A gateway target that signs in as the user needs the user's consent
 * once. The portal signs the person in with your identity provider and
 * walks them through granting it.
 *
 * ### Declaring a portal
 * **Example:** A portal for one gateway's targets
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const portal = yield* AWS.BedrockAgentCore.ConsentPortal("Connect", {
 *   executionRoleArn: role.roleArn,
 *   idpConfig: { credentialProviderArn: login.credentialProviderArn, scopes: ["openid"] },
 *   sources: [{ type: "agentcore-gateway", identifier: gateway.gatewayId }],
 * });
 * ```
 *
 * @resource
 */
export const ConsentPortal = Resource<ConsentPortal>("AWS.BedrockAgentCore.ConsentPortal");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const ConsentPortalProvider = () =>
  Provider.effect(
    ConsentPortal,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: Pick<ConsentPortalProps, "name">) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (consentPortalIdentifier: string) {
        return yield* control
          .getConsentPortal({ consentPortalIdentifier })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listConsentPortals.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.consentPortals ?? [])
          .find((each) => each.name === name && each.status !== "DELETING");
        return summary === undefined ? undefined : yield* getOrUndefined(summary.consentPortalId);
      });

      const waitForSettled = Effect.fn(function* (consentPortalId: string) {
        return yield* getOrUndefined(consentPortalId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (portal) => portal === undefined || !TRANSIENT.has(portal.status),
            times: 60,
          }),
        );
      });

      const toAttributes = (portal: control.GetConsentPortalResponse) => ({
        consentPortalId: portal.consentPortalId,
        consentPortalArn: portal.consentPortalArn,
        name: portal.name,
        portalUrl: portal.portalUrl,
        status: portal.status as string,
      });

      return {
        stables: ["consentPortalId", "consentPortalArn", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            JSON.stringify(news.sources) !== JSON.stringify(olds.sources)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ consentPortalId }) {
          const portal = yield* getOrUndefined(consentPortalId);
          return portal === undefined || portal.status === "DELETING"
            ? undefined
            : toAttributes(portal);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const portal = output?.consentPortalId
            ? yield* getOrUndefined(output.consentPortalId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (portal === undefined || portal.status === "DELETING") return undefined;
          const attrs = toAttributes(portal);
          const tags = yield* readAgentCoreTags(portal.consentPortalArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };

          // 1. OBSERVE
          let portal = output?.consentPortalId
            ? yield* getOrUndefined(output.consentPortalId)
            : undefined;
          if (portal === undefined) portal = yield* findByName(name);

          // 2. ENSURE — a role made in the same deploy is not assumable at
          // once, and a name taken a moment ago is a race.
          if (portal === undefined) {
            const created = yield* control
              .createConsentPortal({
                name,
                description: props.description,
                executionRoleArn: props.executionRoleArn,
                idpConfig: props.idpConfig,
                sources: props.sources,
                tags: desiredTags,
              })
              .pipe(
                retryWhileValidation,
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            portal =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(created.consentPortalId);
          }
          if (portal === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `consent portal '${name}' was neither created nor found`,
            });
          }
          portal = (yield* waitForSettled(portal.consentPortalId)) ?? portal;

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            (portal.description ?? undefined) !== props.description ||
            portal.executionRoleArn !== props.executionRoleArn ||
            !holds(portal.idpConfig, props.idpConfig);
          if (drifted && portal.status === "ACTIVE") {
            yield* control
              .updateConsentPortal({
                consentPortalIdentifier: portal.consentPortalId,
                description: props.description,
                executionRoleArn: props.executionRoleArn,
                idpConfig: props.idpConfig,
              })
              .pipe(retryWhileConflict);
            portal = (yield* waitForSettled(portal.consentPortalId)) ?? portal;
          }
          if (portal.status === "FAILED" || portal.status === "UPDATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `consent portal '${name}' is ${portal.status}: ${portal.statusReason ?? "unknown"}`,
            });
          }
          yield* syncAgentCoreTags(portal.consentPortalArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(portal.consentPortalId);
          return toAttributes(portal);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteConsentPortal({ consentPortalIdentifier: output.consentPortalId })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          yield* getOrUndefined(output.consentPortalId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (portal) => portal === undefined,
              times: 60,
            }),
          );
        }),
      };
    }),
  );

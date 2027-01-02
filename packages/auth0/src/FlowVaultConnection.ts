import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** The app a vault connection holds credentials for. */
export type FlowVaultConnectionAppId =
  | "ACTIVECAMPAIGN"
  | "AIRTABLE"
  | "AUTH0"
  | "BIGQUERY"
  | "CLEARBIT"
  | "DOCUSIGN"
  | "GOOGLE_SHEETS"
  | "HTTP"
  | "HUBSPOT"
  | "JWT"
  | "MAILCHIMP"
  | "MAILJET"
  | "PIPEDRIVE"
  | "SALESFORCE"
  | "SENDGRID"
  | "SLACK"
  | "STRIPE"
  | "TELEGRAM"
  | "TWILIO"
  | "WHATSAPP"
  | "ZAPIER"
  | (string & {});

/**
 * The credentials of a vault connection: a `type` (`BEARER`, `API_KEY`,
 * `BASIC_AUTH`, `WEBHOOK`, `OAUTH_CLIENT_CREDENTIALS`, …) and the fields that
 * type takes. Pass secrets as `Redacted` values.
 */
export type FlowVaultConnectionSetup = auth0.UpdateFlowsVaultConnectionSetup;

export interface FlowVaultConnectionProps {
  /**
   * Name of the connection, shown in the dashboard. Updates in place.
   * Alchemy recognizes the connections it created by their generated name,
   * so a connection with a custom name is never listed by `alchemy nuke`.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * The app the connection holds credentials for (`HTTP`, `SLACK`,
   * `STRIPE`, …). Changing it replaces the connection.
   */
  appId: FlowVaultConnectionAppId;
  /**
   * The credentials. Auth0 never returns them: Alchemy sends them and keeps
   * only a hash in state, so a change is sent on the next deploy. When it is
   * left out, the connection is created without credentials (`ready` is
   * `false`) and an existing connection keeps the ones it holds.
   */
  setup?: FlowVaultConnectionSetup;
}

export interface FlowVaultConnectionAttributes {
  /** ID of the connection (`ac_…`), for a flow action's `params.connection_id`. */
  connectionId: string;
  /** Name of the connection. */
  name: string;
  /** The app the connection holds credentials for. */
  appId: string;
  /** Whether the connection holds credentials. */
  ready: boolean;
  /** The account the credentials belong to, as Auth0 shows it (secrets masked). */
  accountName: string | undefined;
  /** Auth0's fingerprint of the connection; it changes on every update. */
  fingerprint: string;
  /** Hash of the credentials last sent, to detect a change. */
  secretsHash: string | undefined;
}

export type FlowVaultConnection = Resource<
  "Auth0.FlowVaultConnection",
  FlowVaultConnectionProps,
  FlowVaultConnectionAttributes,
  never,
  Providers
>;

/**
 * A Flows Vault connection: credentials for a third-party app (an HTTP
 * endpoint, Slack, Stripe, SendGrid, …) that {@link Flow} actions use
 * through `params.connection_id`, so the flow itself holds no secret.
 *
 * The name and credentials update in place; changing the app replaces the
 * connection. Auth0 never returns the credentials, so Alchemy keeps only a
 * hash of them in state and sends them again when they change. Connections
 * carry no metadata, so Alchemy recognizes the connections it created by
 * their generated name. Auth0 lets a connection be deleted while a flow
 * still uses it; the flow's action then fails at run time.
 *
 * @see https://auth0.com/docs/customize/forms/vault
 *
 * ### Creating a connection
 * **Example:** Bearer token for an HTTP endpoint
 * ```typescript
 * const crm = yield* Auth0.FlowVaultConnection("Crm", {
 *   appId: "HTTP",
 *   setup: { type: "BEARER", token: Redacted.make(crmToken) },
 * });
 * ```
 *
 * **Example:** Slack incoming webhook
 * ```typescript
 * const slack = yield* Auth0.FlowVaultConnection("Slack", {
 *   appId: "SLACK",
 *   setup: { type: "WEBHOOK", url: slackWebhookUrl },
 * });
 * ```
 *
 * ### Using it in a flow
 * **Example:** Post to the endpoint from a flow
 * ```typescript
 * yield* Auth0.Flow("NotifyCrm", {
 *   actions: [
 *     {
 *       id: "notify_crm",
 *       type: "HTTP",
 *       action: "SEND_REQUEST",
 *       params: { connection_id: crm.connectionId, url: "https://crm.example.com/signups" },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Forms
 */
export const FlowVaultConnection = Resource<FlowVaultConnection>("Auth0.FlowVaultConnection");

type ObservedConnection =
  | auth0.GetFlowsVaultConnectionResponseContent
  | auth0.CreateFlowsVaultConnectionResponseContent
  | auth0.UpdateFlowsVaultConnectionResponseContent;

const PAGE_SIZE = 100;

const toAttrs = (
  connection: ObservedConnection,
  secretsHash: string | undefined,
): FlowVaultConnectionAttributes => ({
  connectionId: connection.id,
  name: connection.name ?? "",
  appId: connection.app_id ?? "",
  ready: connection.ready ?? false,
  accountName: connection.account_name ?? undefined,
  fingerprint: connection.fingerprint ?? "",
  secretsHash,
});

/** The credentials with keys sorted and secrets revealed, for hashing only. */
const plainSetup = (value: unknown): unknown =>
  Redacted.isRedacted(value)
    ? Redacted.value(value)
    : Array.isArray(value)
      ? value.map(plainSetup)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([, v]) => v !== undefined)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, v]) => [k, plainSetup(v)]),
          )
        : value;

/**
 * The credentials as sent: every `Redacted` value revealed, also in fields
 * the API types loosely (a JWT setup's `secret`), which would otherwise be
 * serialized as the redacted placeholder.
 */
const wireSetup = (setup: FlowVaultConnectionSetup) =>
  plainSetup(setup) as FlowVaultConnectionSetup;

const hashSetup = (props: FlowVaultConnectionProps) =>
  props.setup === undefined
    ? Effect.succeed(undefined)
    : sha256(
        JSON.stringify([
          "alchemy:auth0-flow-vault-connection",
          props.appId,
          plainSetup(props.setup),
        ]),
      );

/** Get a connection by its ID; `undefined` when missing. */
const getConnection = (connectionId: string) =>
  auth0
    .getFlowsVaultConnection({ id: connectionId })
    .pipe(Effect.catchTag("FlowVaultConnectionNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of connections.
const listConnections = auth0.getFlowsVaultConnections.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((connections) => Array.from(connections) as ObservedConnection[]),
);

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: FlowVaultConnectionProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (connectionId: string | undefined, name: string) {
  if (connectionId !== undefined) {
    const byId = yield* getConnection(connectionId);
    if (byId !== undefined) return { connection: byId as ObservedConnection, byId: true };
  }
  const byName = (yield* listConnections).find((connection) => connection.name === name);
  return byName === undefined ? undefined : { connection: byName, byId: false };
});

export const FlowVaultConnectionProvider = () =>
  Provider.succeed(FlowVaultConnection, {
    stables: ["connectionId"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // Auth0 can't change a connection's app.
      if (!isResolved(news.appId) || news.appId !== olds.appId) {
        // Reconcile finds a connection by its name, so under the same name the
        // replacement would take the old one: delete it first.
        const current = output?.name ?? olds.name;
        return {
          action: "replace",
          deleteFirst: news.name !== undefined && news.name === current,
        } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.connectionId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.connection, output?.secretsHash);
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the connection is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.connectionId === found.connection.id) ||
        found.connection.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      return (yield* listConnections)
        .filter(
          (connection) => connection.id !== undefined && hasPhysicalNameShape(connection.name),
        )
        .map((connection) => toAttrs(connection, undefined));
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { name } = yield* identityOf(id, news);
      const secretsHash = (yield* hashSetup(news)) ?? output?.secretsHash;

      // Observe: by the ID in state, else by the name.
      let connection: ObservedConnection | undefined = (yield* observe(output?.connectionId, name))
        ?.connection;

      // Ensure: create with the app and credentials.
      let fresh = false;
      if (connection === undefined) {
        connection = yield* auth0.createFlowsVaultConnection({
          name,
          app_id: news.appId,
          ...(news.setup !== undefined ? { setup: wireSetup(news.setup) } : {}),
        });
        fresh = true;
      }

      // Sync: the name, and the credentials when they changed since the
      // last deploy (Auth0 never returns them to compare against).
      const patch: Omit<auth0.UpdateFlowsVaultConnectionRequest, "id"> = {};
      if (connection.name !== name) patch.name = name;
      if (!fresh && news.setup !== undefined && secretsHash !== output?.secretsHash) {
        patch.setup = wireSetup(news.setup);
      }
      if (Object.keys(patch).length > 0) {
        connection = yield* auth0.updateFlowsVaultConnection({ id: connection.id, ...patch });
      }
      return toAttrs(connection, secretsHash);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a connection that is already gone.
      yield* auth0.deleteFlowsVaultConnection({ id: output.connectionId });
    }),
  });

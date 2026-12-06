import * as workspaces from "@distilled.cloud/aws/workspaces";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { inRegion, regionOf } from "./internal.ts";

/**
 * Raised when an agentic connector ends in an error status, or is still
 * changing after the wait.
 */
export class AgenticConnectorActivationFailed extends Data.TaggedError(
  "AgenticConnectorActivationFailed",
)<{
  message: string;
  /** The ID of the connector. */
  agenticConnectorId: string;
  /** The activation status the connector was left in. */
  status: workspaces.AgenticConnectorActivationStatus;
}> {}

export interface AgenticConnectorActivationProps {
  /**
   * ID of the agentic connector to activate, such as `wsacn-github` or
   * `wsacn-asana`. Changing it replaces the activation.
   */
  agenticConnectorId: string;

  /**
   * AWS region to activate the connector in. Defaults to the stack's region.
   * Agentic WorkSpaces is not available in every region. Changing the region
   * replaces the activation.
   */
  region?: string;
}

export interface AgenticConnectorActivation extends Resource<
  "AWS.WorkSpaces.AgenticConnectorActivation",
  AgenticConnectorActivationProps,
  {
    /** The ID of the connector. */
    agenticConnectorId: string;
    /** The name of the connector, such as `github`. */
    connectorName: string;
    /** Where the connector's server runs: `HOSTED` or `LOCAL`. */
    serverType: workspaces.AgenticConnectorServerType;
    /** How the connector authenticates: `OAUTH`, `API_KEY` or `NONE`. */
    authType: workspaces.AgenticConnectorAuthType;
    /** The URL of a hosted connector's server. */
    url: string | undefined;
    /** The region the connector is activated in. */
    region: string;
  },
  never,
  Providers
> {}

/**
 * An agentic connector activated for the account, so persona configurations
 * and WorkSpaces can give it to their agents. A connector is a tool server
 * that AWS manages, such as GitHub or Asana.
 *
 * The account must be set up first (see `AgenticAccountSetup`). An account
 * can have up to 25 activated connectors. Destroying the activation
 * deactivates the connector.
 *
 * ### Activating a Connector
 * **Example:** Activate the GitHub connector
 * ```typescript
 * import * as WorkSpaces from "@alchemy.run/aws/WorkSpaces";
 *
 * const github = yield* WorkSpaces.AgenticConnectorActivation("GitHub", {
 *   agenticConnectorId: "wsacn-github",
 * });
 * ```
 *
 * **Example:** Set the account up and activate a connector in one stack
 * ```typescript
 * const setup = yield* WorkSpaces.AgenticAccountSetup("Agentic", {
 *   region: "us-east-2",
 * });
 *
 * // Passing `setup.region` makes the activation wait for setup.
 * const github = yield* WorkSpaces.AgenticConnectorActivation("GitHub", {
 *   agenticConnectorId: "wsacn-github",
 *   region: setup.region,
 * });
 * ```
 *
 * ### Using a Connector in a Persona
 * **Example:** Give a persona's agents the connector
 * ```typescript
 * const persona = yield* WorkSpaces.AgenticPersonaConfiguration("Engineer", {
 *   modelIds: ["anthropic.claude-sonnet-5-5"],
 *   agenticConnectorIds: [github.agenticConnectorId],
 * });
 * ```
 *
 * @resource
 */
export const AgenticConnectorActivation = Resource<AgenticConnectorActivation>(
  "AWS.WorkSpaces.AgenticConnectorActivation",
);

const toAttributes = (
  live: workspaces.AgenticConnector,
  region: string,
): AgenticConnectorActivation["Attributes"] => ({
  agenticConnectorId: live.Id,
  connectorName: live.Name,
  serverType: live.ServerType,
  authType: live.AuthType,
  url: live.Url,
  region,
});

/** Read a connector; an unknown ID becomes `undefined`. */
const readConnector = (agenticConnectorId: string) =>
  workspaces
    .batchGetAgenticConnector({ AgenticConnectorIds: [agenticConnectorId] })
    .pipe(Effect.map((r) => r.Connectors.find((connector) => connector.Id === agenticConnectorId)));

const changing = (status: workspaces.AgenticConnectorActivationStatus) =>
  status === "PENDING" || status === "PENDING_DELETE";

/** Set the connector's target status and wait for the change to finish. */
const converge = Effect.fn(function* (
  agenticConnectorId: string,
  target: "ACTIVATED" | "DEACTIVATED",
) {
  let live = (yield* workspaces.updateAgenticConnectorActivationStatus({
    AgenticConnectorId: agenticConnectorId,
    ActivationStatus: target,
  })).AgenticConnector;
  if (changing(live.ActivationStatus)) {
    live =
      (yield* readConnector(agenticConnectorId).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("3 seconds"),
          until: (connector) => connector === undefined || !changing(connector.ActivationStatus),
          times: 20,
        }),
      )) ?? live;
  }
  if (live.ActivationStatus !== target) {
    return yield* new AgenticConnectorActivationFailed({
      message: `Agentic connector ${agenticConnectorId} is ${live.ActivationStatus}, not ${target}.`,
      agenticConnectorId,
      status: live.ActivationStatus,
    });
  }
  return live;
});

export const AgenticConnectorActivationProvider = () =>
  Provider.effect(
    AgenticConnectorActivation,
    Effect.gen(function* () {
      return AgenticConnectorActivation.Provider.of({
        stables: ["agenticConnectorId", "connectorName", "region"],

        list: Effect.fn(function* () {
          const region = yield* regionOf(undefined);
          return yield* workspaces.listAgenticConnectors
            .items({ ActivationStatus: "ACTIVATED" })
            .pipe(
              Stream.mapEffect((summary) => readConnector(summary.Id), { concurrency: 5 }),
              Stream.filter((live) => live !== undefined),
              Stream.map((live) => toAttributes(live, region)),
              Stream.runCollect,
              Effect.map((chunk) => Array.from(chunk)),
            );
        }),

        // An activation carries no tags. One this stack has no record of was
        // made by someone else, and destroying it would deactivate theirs.
        read: Effect.fn(function* ({ olds, output }) {
          const agenticConnectorId = output?.agenticConnectorId ?? olds?.agenticConnectorId;
          if (agenticConnectorId === undefined) return undefined;
          const region = yield* regionOf(output?.region ?? olds?.region);
          const live = yield* readConnector(agenticConnectorId).pipe(inRegion(region));
          if (live === undefined || live.ActivationStatus === "DEACTIVATED") return undefined;
          const attrs = toAttributes(live, region);
          return output === undefined ? Unowned(attrs) : attrs;
        }),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (
            news.agenticConnectorId !== olds.agenticConnectorId ||
            (yield* regionOf(news.region)) !== (yield* regionOf(olds.region))
          ) {
            return { action: "replace" } as const;
          }
        }),

        reconcile: Effect.fn(function* ({ news, output, session }) {
          const agenticConnectorId = output?.agenticConnectorId ?? news.agenticConnectorId;
          const region = yield* regionOf(output?.region ?? news.region);

          return yield* inRegion(region)(
            Effect.gen(function* () {
              // OBSERVE
              const observed = yield* readConnector(agenticConnectorId);

              // ENSURE — activation is asynchronous, and repeating it is safe.
              // An unknown connector ID fails here with ResourceNotFoundException.
              if (observed?.ActivationStatus === "ACTIVATED") {
                return toAttributes(observed, region);
              }
              const live = yield* converge(agenticConnectorId, "ACTIVATED");
              yield* session.note(`Activated agentic connector ${agenticConnectorId}`);
              return toAttributes(live, region);
            }),
          );
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* converge(output.agenticConnectorId, "DEACTIVATED").pipe(
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
            inRegion(output.region),
          );
        }),
      });
    }),
  );

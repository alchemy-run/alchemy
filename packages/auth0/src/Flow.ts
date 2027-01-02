import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * One action of a flow (`STORE_VARS`, `UPDATE_USER`, an HTTP request, a
 * Slack message, …), in the Management API's shape, as the Flows editor
 * exports it. Actions that call a third party name a
 * {@link FlowVaultConnection} in `params.connection_id`.
 */
export type FlowAction = auth0.FlowAction;

export interface FlowProps {
  /**
   * Name of the flow, shown in the dashboard. Updates in place. Alchemy
   * recognizes the flows it created by their generated name, so a flow with
   * a custom name is never listed by `alchemy nuke`. At most 150 characters.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * The actions the flow runs, in order. Each has an `id` unique in the
   * flow, a `type` (the app: `FLOW`, `AUTH0`, `HTTP`, …), an `action` and
   * its `params`, which can read form fields (`{{fields.company}}`) and the
   * output of earlier actions (`{{actions.<id>.…}}`). Updates in place.
   * When it is left out, the flow's actions are left as they are (unless
   * an earlier deploy set them, then they are removed).
   */
  actions?: FlowAction[];
}

export interface FlowAttributes {
  /** ID of the flow (`af_…`). */
  flowId: string;
  /** Name of the flow. */
  name: string;
}

export type Flow = Resource<"Auth0.Flow", FlowProps, FlowAttributes, never, Providers>;

/**
 * An Auth0 Flow: a no-code sequence of actions a {@link Form} runs with the
 * values the user entered, such as updating the user's metadata, calling
 * an HTTP endpoint or posting to Slack. A form runs it from a `FLOW` node
 * (`config.flow_id`) or after submit (`ending.after_submit.flow_id`).
 *
 * Every setting updates in place, the name included. The actions are in
 * the Management API's shape, the same JSON the Flows editor exports.
 * Actions that call a third party use the credentials of a
 * {@link FlowVaultConnection}. Flows carry no metadata, so Alchemy
 * recognizes the flows it created by their generated name. Auth0 refuses
 * to delete a flow a form still runs, so the form is deleted first.
 *
 * @see https://auth0.com/docs/customize/forms/flows
 *
 * ### Creating a flow
 * **Example:** Store a form field in a flow variable
 * ```typescript
 * const flow = yield* Auth0.Flow("SaveCompany", {
 *   actions: [
 *     {
 *       id: "store_company",
 *       type: "FLOW",
 *       action: "STORE_VARS",
 *       params: { vars: { company: "{{fields.company}}" } },
 *     },
 *   ],
 * });
 * ```
 *
 * ### Calling an HTTP endpoint
 * **Example:** Post the form's fields with a bearer token from the vault
 * ```typescript
 * const crm = yield* Auth0.FlowVaultConnection("Crm", {
 *   appId: "HTTP",
 *   setup: { type: "BEARER", token: Redacted.make(crmToken) },
 * });
 * const flow = yield* Auth0.Flow("NotifyCrm", {
 *   actions: [
 *     {
 *       id: "notify_crm",
 *       type: "HTTP",
 *       action: "SEND_REQUEST",
 *       params: {
 *         connection_id: crm.connectionId,
 *         url: "https://crm.example.com/signups",
 *         method: "POST",
 *         payload: { company: "{{fields.company}}" },
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Forms
 */
export const Flow = Resource<Flow>("Auth0.Flow");

type ObservedFlow =
  | auth0.GetFlowResponseContent
  | auth0.CreateFlowResponseContent
  | auth0.UpdateFlowResponseContent
  | auth0.FlowSummary;

const PAGE_SIZE = 100;

const toAttrs = (flow: ObservedFlow): FlowAttributes => ({
  flowId: flow.id,
  name: flow.name ?? "",
});

/** Get a flow by its ID; `undefined` when missing. */
const getFlow = (flowId: string) =>
  auth0.getFlow({ id: flowId }).pipe(Effect.catchTag("FlowNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of flows.
const listFlows = auth0.getFlows.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((flows) => Array.from(flows) as auth0.FlowSummary[]),
);

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: FlowProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (flowId: string | undefined, name: string) {
  if (flowId !== undefined) {
    const byId = yield* getFlow(flowId);
    if (byId !== undefined) return { flow: byId as ObservedFlow, byId: true };
  }
  const summary = (yield* listFlows).find((flow) => flow.name === name);
  if (summary === undefined) return undefined;
  // The list holds summaries only: read the whole flow.
  const flow = yield* getFlow(summary.id);
  return flow === undefined ? undefined : { flow: flow as ObservedFlow, byId: false };
});

export const FlowProvider = () =>
  Provider.succeed(Flow, {
    stables: ["flowId"],
    // A flow's actions use vault connections: delete the flow first.
    nuke: { dependsOn: ["Auth0.FlowVaultConnection"] },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // The name and actions update in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.flowId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.flow);
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the flow is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.flowId === found.flow.id) ||
        found.flow.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      return (yield* listFlows)
        .filter((flow) => flow.id !== undefined && hasPhysicalNameShape(flow.name))
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const { name } = yield* identityOf(id, news);

      // Observe: by the ID in state, else by the name.
      let flow: ObservedFlow | undefined = (yield* observe(output?.flowId, name))?.flow;

      // Ensure: create with the name and actions.
      if (flow === undefined) {
        flow = yield* auth0.createFlow({
          name,
          ...(news.actions !== undefined ? { actions: news.actions } : {}),
        });
      }

      // Sync: PATCH what differs from what Auth0 holds. Auth0 answers each
      // action with its defaults filled in (`allow_failure`, `mask_output`),
      // so only the keys the props set are compared.
      const observed = "actions" in flow ? flow.actions : undefined;
      const patch: Omit<auth0.UpdateFlowRequest, "id"> = {};
      if (flow.name !== name) patch.name = name;
      if (news.actions !== undefined) {
        if (!sameValue(observed ?? [], news.actions)) patch.actions = news.actions;
      } else if (olds?.actions !== undefined && observed != null) {
        // Actions an earlier deploy set and the props no longer do.
        patch.actions = null;
      }
      if (Object.keys(patch).length > 0) {
        flow = yield* auth0.updateFlow({ id: flow.id, ...patch });
      }
      return toAttrs(flow);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a flow that is already gone, and 409
      // (`FlowInUse`) while a form still runs it: the form that ran it may
      // have been deleted a moment ago.
      yield* auth0.deleteFlow({ id: output.flowId }).pipe(
        Effect.retry({
          while: (error) => error._tag === "FlowInUse",
          schedule: Schedule.spaced("3 seconds"),
          times: 8,
        }),
      );
    }),
  });

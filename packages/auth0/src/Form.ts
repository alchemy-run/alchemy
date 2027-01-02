import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * One node of a form: a `STEP` (a page of components), a `FLOW` (runs a
 * {@link Flow}) or a `ROUTER` (branches on rules), in the Management API's
 * shape, as the Forms editor exports it.
 */
export type FormNode = auth0.FormNode;

export interface FormProps {
  /**
   * Name of the form, shown in the dashboard. Updates in place. Alchemy
   * recognizes the forms it created by their generated name, so a form with
   * a custom name is never listed by `alchemy nuke`. At most 150 characters.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * The form's nodes (steps, flows and routers), each pointing at the next
   * one with `next_node` (a node `id`, or `"$ending"`). Updates in place.
   * When it is left out, the form's nodes are left as they are (unless an
   * earlier deploy set them, then they are removed).
   */
  nodes?: FormNode[];
  /**
   * The start node: the first node to show (`next_node`) and the hidden
   * fields the form reads from the query string.
   */
  start?: auth0.FormStartNode;
  /**
   * The ending node: where the user goes after the last node
   * (`redirection`), a flow to run after submit (`after_submit.flow_id`),
   * and whether the login transaction resumes (`resume_flow`).
   * @default { resume_flow: true }
   */
  ending?: auth0.FormEndingNode;
  /** Custom error messages (`errors`) and custom message keys (`custom`). */
  messages?: auth0.FormMessages;
  /**
   * The primary language and the default language of the form.
   * @default { primary: "en" }
   */
  languages?: auth0.FormLanguages;
  /** Translations, keyed by language and then by component key. */
  translations?: auth0.FormTranslations;
  /** Custom CSS for the form (`css`). */
  style?: auth0.FormStyle;
}

export interface FormAttributes {
  /** ID of the form (`ap_…`). */
  formId: string;
  /** Name of the form. */
  name: string;
}

export type Form = Resource<"Auth0.Form", FormProps, FormAttributes, never, Providers>;

/**
 * An Auth0 Form: a custom step in the Universal Login flow (progressive
 * profiling, consent, extra sign-up fields) built from nodes. A `STEP` node
 * shows components (fields, text, buttons), a `FLOW` node runs a
 * {@link Flow} with the values the user entered, and a `ROUTER` node
 * branches. An Action sends the user to the form with
 * `api.prompt.render(formId)`.
 *
 * Every setting updates in place, the name included. The node graph is in
 * the Management API's shape (`next_node`, `flow_id`, …), the same JSON the
 * Forms editor exports, so a form designed in the dashboard can be copied
 * into the stack. Forms carry no metadata, so Alchemy recognizes the forms
 * it created by their generated name.
 *
 * @see https://auth0.com/docs/customize/forms
 *
 * ### Creating a form
 * **Example:** A one-step form that asks for the user's company
 * ```typescript
 * const form = yield* Auth0.Form("Profile", {
 *   start: { next_node: "company_step" },
 *   nodes: [
 *     {
 *       id: "company_step",
 *       type: "STEP",
 *       config: {
 *         components: [
 *           { id: "company", category: "FIELD", type: "TEXT", label: "Company", required: true },
 *         ],
 *         next_node: "$ending",
 *       },
 *     },
 *   ],
 *   ending: { resume_flow: true },
 * });
 * ```
 *
 * ### Running a flow from a form
 * **Example:** Store the company in the user's metadata
 * ```typescript
 * const saveCompany = yield* Auth0.Flow("SaveCompany", {
 *   actions: [
 *     {
 *       id: "store_company",
 *       type: "FLOW",
 *       action: "STORE_VARS",
 *       params: { vars: { company: "{{fields.company}}" } },
 *     },
 *   ],
 * });
 * const form = yield* Auth0.Form("Profile", {
 *   start: { next_node: "company_step" },
 *   nodes: [
 *     {
 *       id: "company_step",
 *       type: "STEP",
 *       config: {
 *         components: [{ id: "company", category: "FIELD", type: "TEXT", label: "Company" }],
 *         next_node: "save_company",
 *       },
 *     },
 *     {
 *       id: "save_company",
 *       type: "FLOW",
 *       config: { flow_id: saveCompany.flowId, next_node: "$ending" },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Forms
 */
export const Form = Resource<Form>("Auth0.Form");

type ObservedForm =
  | auth0.GetFormResponseContent
  | auth0.CreateFormResponseContent
  | auth0.UpdateFormResponseContent
  | auth0.FormSummary;

const PAGE_SIZE = 100;

/** The settings Alchemy manages, by API field. */
const FIELDS = [
  "nodes",
  "start",
  "ending",
  "messages",
  "languages",
  "translations",
  "style",
] as const satisfies ReadonlyArray<keyof FormProps & keyof auth0.CreateFormRequest>;

const toAttrs = (form: ObservedForm): FormAttributes => ({
  formId: form.id,
  name: form.name ?? "",
});

/** Get a form by its ID; `undefined` when missing. */
const getForm = (formId: string) =>
  auth0.getForm({ id: formId }).pipe(Effect.catchTag("FormNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of forms.
const listForms = auth0.getForms.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((forms) => Array.from(forms) as auth0.FormSummary[]),
);

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: FormProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (formId: string | undefined, name: string) {
  if (formId !== undefined) {
    const byId = yield* getForm(formId);
    if (byId !== undefined) return { form: byId as ObservedForm, byId: true };
  }
  const summary = (yield* listForms).find((form) => form.name === name);
  if (summary === undefined) return undefined;
  // The list holds summaries only: read the whole form.
  const form = yield* getForm(summary.id);
  return form === undefined ? undefined : { form: form as ObservedForm, byId: false };
});

export const FormProvider = () =>
  Provider.succeed(Form, {
    stables: ["formId"],
    // A form's FLOW nodes run flows: delete the form first.
    nuke: { dependsOn: ["Auth0.Flow"] },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.formId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.form);
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the form is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.formId === found.form.id) ||
        found.form.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      return (yield* listForms)
        .filter((form) => form.id !== undefined && hasPhysicalNameShape(form.name))
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const { name } = yield* identityOf(id, news);

      // Observe: by the ID in state, else by the name.
      let form: ObservedForm | undefined = (yield* observe(output?.formId, name))?.form;

      // Ensure: create with every setting at once.
      if (form === undefined) {
        const body: auth0.CreateFormRequest = { name };
        for (const field of FIELDS) {
          if (news[field] !== undefined) Object.assign(body, { [field]: news[field] });
        }
        form = yield* auth0.createForm(body);
      }

      // Sync: PATCH what differs from what Auth0 holds. A setting an earlier
      // deploy set and the props no longer do is cleared (`null`).
      const observed = form as Partial<Record<(typeof FIELDS)[number], unknown>>;
      const patch: Omit<auth0.UpdateFormRequest, "id"> = {};
      if (form.name !== name) patch.name = name;
      for (const field of FIELDS) {
        const desired = news[field];
        if (desired !== undefined) {
          if (!sameValue(observed[field], desired)) Object.assign(patch, { [field]: desired });
        } else if (olds?.[field] !== undefined && observed[field] != null) {
          Object.assign(patch, { [field]: null });
        }
      }
      if (Object.keys(patch).length > 0) {
        form = yield* auth0.updateForm({ id: form.id, ...patch });
      }
      return toAttrs(form);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a form that is already gone.
      yield* auth0.deleteForm({ id: output.formId });
    }),
  });

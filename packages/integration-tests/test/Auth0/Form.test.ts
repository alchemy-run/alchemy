import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:form", "live"];

/** An out-of-band call that waits out the tenant-wide 429 other suites cause. */
const oob = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

const waitUntilGone = <E extends { readonly _tag: string }, R>(
  read: Effect.Effect<unknown, E, R>,
  tag: E["_tag"],
) =>
  oob(read).pipe(
    Effect.as("found" as const),
    Effect.catchIf(
      (error) => error._tag === tag,
      () => Effect.succeed("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** A flow and a form that asks for a company, then runs the flow. */
const app = (label: string, extra: Partial<Auth0.FormProps>) =>
  Effect.gen(function* () {
    const flow = yield* Auth0.Flow("SaveCompany", {
      actions: [
        {
          id: "store_company",
          type: "FLOW",
          action: "STORE_VARS",
          params: { vars: { company: "{{fields.company}}" } },
        },
      ],
    });
    const form = yield* Auth0.Form("Profile", {
      start: { next_node: "company_step" },
      nodes: [
        {
          id: "company_step",
          type: "STEP",
          config: {
            components: [{ id: "company", category: "FIELD", type: "TEXT", label, required: true }],
            next_node: "save_company",
          },
        },
        {
          id: "save_company",
          type: "FLOW",
          config: { flow_id: flow.flowId, next_node: "$ending" },
        },
      ],
      ending: { resume_flow: true },
      ...extra,
    });
    return { flow, form };
  });

test.provider(
  "create a form that runs a flow, update it, clear what it no longer sets, list it, and delete both",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app("Company", {}));
      const { formId } = first.form;
      expect(formId.startsWith("ap_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.form.name)).toBe(true);

      const fetched = yield* oob(auth0.getForm({ id: formId }));
      expect(fetched.name).toEqual(first.form.name);
      expect(fetched.start).toEqual({ next_node: "company_step" });
      expect(fetched.nodes?.map((node) => node.id)).toEqual(["company_step", "save_company"]);
      const flowNode = fetched.nodes?.[1] as auth0.FormFlow;
      expect(flowNode.config.flow_id).toEqual(first.flow.flowId);

      // Update in place: a new label, custom messages and CSS.
      const second = yield* stack.deploy(
        app("Company name", {
          messages: { errors: { ERR_REQUIRED_PROPERTY: "This field is required." } },
          style: { css: ".af-step { color: #112233; }" },
        }),
      );
      expect(second.form.formId).toEqual(formId);
      const updated = yield* oob(auth0.getForm({ id: formId }));
      const step = updated.nodes?.[0] as auth0.FormStep;
      const field = step.config?.components?.[0] as auth0.FormFieldText;
      expect(field.label).toEqual("Company name");
      expect(updated.messages?.errors).toEqual({
        ERR_REQUIRED_PROPERTY: "This field is required.",
      });
      expect(updated.style?.css).toEqual(".af-step { color: #112233; }");

      // Redeploying the same form sends nothing.
      yield* stack.deploy(
        app("Company name", {
          messages: { errors: { ERR_REQUIRED_PROPERTY: "This field is required." } },
          style: { css: ".af-step { color: #112233; }" },
        }),
      );
      const same = yield* oob(auth0.getForm({ id: formId }));
      expect(same.updated_at).toEqual(updated.updated_at);

      // Settings left out that an earlier deploy set are cleared.
      yield* stack.deploy(app("Company name", {}));
      const cleared = yield* oob(auth0.getForm({ id: formId }));
      expect(cleared.messages ?? undefined).toBeUndefined();
      expect(cleared.style ?? undefined).toBeUndefined();
      expect(cleared.nodes?.length).toEqual(2);

      const provider = yield* Provider.findProvider(Auth0.Form);
      const listed = yield* provider.list();
      expect(listed.some((form) => form.formId === formId)).toBe(true);
      expect(listed.every((form) => Auth0.hasPhysicalNameShape(form.name))).toBe(true);

      // The form goes first: Auth0 refuses to delete a flow a form runs.
      yield* stack.destroy();
      expect(yield* waitUntilGone(auth0.getForm({ id: formId }), "FormNotFound")).toEqual("gone");
      expect(
        yield* waitUntilGone(auth0.getFlow({ id: first.flow.flowId }), "FlowNotFound"),
      ).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

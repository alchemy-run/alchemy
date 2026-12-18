import type * as Views from "@distilled.cloud/slack/views";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { App } from "./App.ts";

export type OpenViewRequest = Views.ViewsOpenRequest;

/**
 * Open a modal for a member, in answer to an interaction's `trigger_id` (`views.open`). Workspace-wide: it binds to no resource.
 *
 * Calls run as the bot of the `app` it is given. Provide
 * `Slack.OpenViewHttp` on the Worker or Function.
 *
 * ### Calling it at runtime
 * **Example:** Open a modal for a member, in answer to an interaction's `trigger_id`
 * ```typescript
 * const open = yield* Slack.OpenView(app);
 * yield* open({ trigger_id: payload.trigger_id, view: { type: "modal", title: { type: "plain_text", text: "Deploy" }, blocks: [] } });
 * ```
 *
 * @binding
 * @product View
 */
export interface OpenView extends Binding.Service<
  OpenView,
  "Slack.OpenView",
  (
    app: App,
  ) => Effect.Effect<
    (
      request: OpenViewRequest,
    ) => Effect.Effect<Views.ViewsOpenResponse, Views.ViewsOpenError, RuntimeContext>
  >
> {}

export const OpenView = Binding.Service<OpenView>("Slack.OpenView");

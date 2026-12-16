import * as workos from "@distilled.cloud/workos/workos";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { WorkosConflict } from "./Errors.ts";
import type { Providers } from "./Providers.ts";
import { catchNotFound } from "./Util.ts";

/**
 * Properties for the environment's AuthKit JWT template (singleton).
 * content is the template body; it must render to a JSON object and may
 * not set reserved claims (sub, iss, ...) - WorkOS rejects those with a
 * 422 naming the claim.
 */
export interface JwtTemplateProps {
  /** The JWT template body (a JSON object template). */
  content: string;
}

/** Output attributes of the deployed JWT template. */
export interface JwtTemplateAttributes {
  /** The JWT template body. */
  content: string;
  /** Creation timestamp (ISO 8601) when reported. */
  createdAt?: string;
  /** Last-update timestamp (ISO 8601) when reported. */
  updatedAt?: string;
}

export type JwtTemplate = Resource<
  "WorkOS.JwtTemplate",
  JwtTemplateProps,
  JwtTemplateAttributes,
  never,
  Providers
>;

/**
 * The environment's AuthKit JWT template: a singleton custom-claims
 * template applied to access tokens. There is at most one per
 * environment, addressed by a fixed path (no id, no create/delete: the
 * update operation sets it, get reads it, and an unset template is a
 * NotFound).
 *
 * Destroying this resource fails with WorkosConflict: remove the
 * resource to stop managing the template; clear it in the WorkOS
 * dashboard if needed.
 *
 * ### Setting a JWT Template
 * **Example:** Add the organization id as a custom claim
 * ```typescript
 * yield* WorkOS.JwtTemplate("AuthKitClaims", {
 *   content: "{\"org_id\":\"{{organization.id}}\"}",
 * });
 * ```
 *
 * @resource
 */
export const JwtTemplate = Resource<JwtTemplate>("WorkOS.JwtTemplate");

const toAttributes = (api: workos.JwtTemplate): JwtTemplateAttributes => ({
  content: api.content,
  createdAt: api.created_at,
  updatedAt: api.updated_at,
});

const getTemplate = () => catchNotFound(workos.GetJwtTemplatesControllerJwtTemplate({}));

const readJwtTemplate = Effect.fn(function* () {
  const found = yield* getTemplate();
  return found ? toAttributes(found) : undefined;
});

export const JwtTemplateProvider = () =>
  Provider.succeed(JwtTemplate, {
    read: readJwtTemplate,

    list: () => Effect.map(getTemplate(), (found) => (found ? [toAttributes(found)] : [])),

    reconcile: Effect.fn(function* ({ news }) {
      const current = yield* getTemplate();
      if (current && current.content === news.content) {
        return toAttributes(current);
      }
      const updated = yield* workos.UpdateJwtTemplatesControllerJwtTemplate({
        content: news.content,
      });
      return toAttributes(updated);
    }),

    // The template is a singleton with no delete operation: unset it in
    // the dashboard, or remove this resource to stop managing it.
    delete: Effect.fn(function* () {
      return yield* new WorkosConflict({
        message:
          "The AuthKit JWT template was not deleted: it is a singleton with no delete endpoint. Remove the JwtTemplate resource from the stack to stop managing it; clear the template in the WorkOS dashboard if needed.",
      });
    }),
  });

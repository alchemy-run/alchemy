import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

export interface UniversalLoginTemplateProps {
  /**
   * The page template: a Liquid HTML document that must contain the
   * `{%- auth0:head -%}` and `{%- auth0:widget -%}` tags, where Auth0 puts
   * its head elements and the login widget.
   */
  template: string;
  /**
   * The `domain` of a {@link CustomDomain} in the same stack. Auth0 accepts
   * page templates only on a tenant with a custom domain: passing it here
   * makes the template wait for the domain on deploy, and makes destroy
   * write the template back before the domain is deleted. It is not sent to
   * Auth0.
   */
  customDomain?: string;
}

export interface UniversalLoginTemplateAttributes {
  /** The page template. */
  template: string;
  /**
   * The tenant's template before the stack first set it, or `null` when it
   * had none. `delete` writes it back, or deletes the template when it was
   * `null`.
   */
  captured: string | null;
}

export type UniversalLoginTemplate = Resource<
  "Auth0.UniversalLoginTemplate",
  UniversalLoginTemplateProps,
  UniversalLoginTemplateAttributes,
  never,
  Providers
>;

/**
 * The tenant's Universal Login page template: the HTML page every
 * Universal Login prompt renders in, written in Liquid, with your own
 * header, footer, styles and scripts around the login widget.
 *
 * A tenant holds one template. The first deploy records the current one
 * (or that there was none), and destroying the stack writes it back (or
 * deletes the template). Auth0 accepts page templates only on a tenant with
 * at least one {@link CustomDomain}; otherwise every call fails with
 * `CustomDomainRequired`. Pass the domain as `customDomain` when the stack
 * creates it, so the template is set after it and written back before it
 * is deleted.
 *
 * @see https://auth0.com/docs/customize/login-pages/universal-login/customize-templates
 *
 * ### Customizing the login page
 * **Example:** A page with a header around the widget
 * ```typescript
 * const login = yield* Auth0.CustomDomain("Login", { domain: "login.example.com" });
 * yield* Auth0.UniversalLoginTemplate("LoginPage", {
 *   customDomain: login.domain,
 *   template: `<!DOCTYPE html>
 * <html lang="{{locale}}">
 *   <head>{%- auth0:head -%}</head>
 *   <body class="_widget-auto-layout">
 *     <header>Acme</header>
 *     {%- auth0:widget -%}
 *   </body>
 * </html>`,
 * });
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const UniversalLoginTemplate = Resource<UniversalLoginTemplate>(
  "Auth0.UniversalLoginTemplate",
);

/** The template body, or `null` when the tenant has none. */
const observe = auth0.getUniversalLogin({}).pipe(
  Effect.map((response): string | null =>
    typeof response === "string" ? response : (response.body ?? null),
  ),
  Effect.catchTag("UniversalLoginTemplateNotFound", () => Effect.succeed(null)),
);

const put = (template: string) => auth0.putUniversalLogin({ body: { template } });

/** Write back the captured template, or delete the template when there was none. */
const restore = Effect.fn(function* (captured: string | null) {
  const observed = yield* observe;
  if (captured === null) {
    // The tenant had no template before the stack.
    if (observed !== null) yield* auth0.deleteUniversalLogin({});
    return;
  }
  if (observed !== captured) yield* put(captured);
});

export const UniversalLoginTemplateProvider = () =>
  Provider.succeed(UniversalLoginTemplate, {
    // One template per tenant: nuke never deletes it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // The template updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      const template = yield* observe;
      if (template === null) return undefined;
      // A singleton has no owner to check.
      return { template, captured: output !== undefined ? output.captured : template };
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      // Observe, and capture the template the first time the stack sets it.
      const observed = yield* observe;
      const captured = output !== undefined ? output.captured : observed;
      // Sync: the template is one document, PUT whole when it differs.
      if (observed !== news.template) yield* put(news.template);
      return { template: news.template, captured };
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* restore(output.captured).pipe(
        // Once the tenant has no custom domain left, Auth0 refuses every
        // template call and no longer renders the template: there is
        // nothing left to write back.
        Effect.catchTag("CustomDomainRequired", () => Effect.void),
      );
    }),
  });

import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { sameValue } from "./internal/Compare.ts";
import { changedFields, hasFields } from "./internal/Singleton.ts";
import type { Providers } from "./Providers.ts";

/**
 * An email Auth0 sends: `verify_email`, `verify_email_by_code`,
 * `auth_email_by_code`, `reset_email`, `reset_email_by_code`,
 * `welcome_email`, `blocked_account`, `stolen_credentials`,
 * `enrollment_email`, `mfa_oob_code`, `user_invitation`,
 * `async_approval` (paid add-on), or the legacy `change_password` and
 * `password_reset`.
 */
export type EmailTemplateName = auth0.EmailTemplateNameEnum | (string & {});

export interface EmailTemplateProps {
  /** The email this template customizes. Changing it replaces the resource. */
  template: EmailTemplateName;
  /** The HTML body, in Liquid syntax (e.g. `{{ user.email }}`, `{{ url }}`). */
  body: string;
  /** The subject line (Liquid). */
  subject: string;
  /**
   * The sender address. Auth0 accepts an address only while the tenant has
   * an enabled {@link EmailProvider}; `""` sends from the provider's
   * default address.
   * @default ""
   */
  from?: string;
  /**
   * The template language.
   * @default "liquid"
   */
  syntax?: "liquid";
  /**
   * Whether Auth0 sends this email.
   * @default true
   */
  enabled?: boolean;
  /**
   * Where the user lands after the email's action (verify, reset). Needs
   * an Enterprise plan.
   */
  resultUrl?: string;
  /** How long the email's link stays valid, in seconds. */
  urlLifetimeInSeconds?: number;
  /**
   * Whether `reset_email` and `verify_email` add the user's email as the
   * `email` parameter of the result URL.
   * @default true
   */
  includeEmailInRedirect?: boolean;
}

export interface EmailTemplateAttributes {
  /** The email this template customizes. */
  template: string;
  /** The HTML body. */
  body: string | undefined;
  /** The subject line. */
  subject: string | undefined;
  /** The sender address. */
  from: string | undefined;
  /** The template language. */
  syntax: string | undefined;
  /** Whether Auth0 sends this email. */
  enabled: boolean | undefined;
  /** Where the user lands after the email's action. */
  resultUrl: string | undefined;
  /** How long the email's link stays valid, in seconds. */
  urlLifetimeInSeconds: number | undefined;
  /** Whether the user's email is added to the result URL. */
  includeEmailInRedirect: boolean | undefined;
  /**
   * The template before this stack first set it, keyed by Management API
   * field name, or `null` when the tenant had none. `delete` writes it
   * back (or disables the template when there was none).
   */
  captured: Record<string, unknown> | null;
}

export type EmailTemplate = Resource<
  "Auth0.EmailTemplate",
  EmailTemplateProps,
  EmailTemplateAttributes,
  never,
  Providers
>;

/**
 * The template of one email Auth0 sends: verification, welcome, password
 * reset, blocked account, MFA enrollment, invitation.
 *
 * Each email has one template per tenant, so the resource never owns it:
 * the first deploy records the current template, and destroying the stack
 * writes it back. Auth0 has no API to delete a template, so one that did
 * not exist before the stack is disabled on destroy (Auth0 then sends its
 * default email). Changing `template` replaces the resource. `alchemy
 * nuke` never touches templates.
 *
 * @see https://auth0.com/docs/customize/email/email-templates
 *
 * ### Customizing an email
 * **Example:** A welcome email
 * ```typescript
 * yield* Auth0.EmailTemplate("Welcome", {
 *   template: "welcome_email",
 *   subject: "Welcome to Acme",
 *   body: "<p>Hi {{ user.name }}, welcome to Acme!</p>",
 * });
 * ```
 *
 * **Example:** A verification email sent from your own address
 * ```typescript
 * // A sender address needs an enabled email provider on the tenant.
 * yield* Auth0.EmailProvider("Email", {
 *   name: "sendgrid",
 *   credentials: { apiKey: yield* Config.Redacted("SENDGRID_API_KEY") },
 * });
 * yield* Auth0.EmailTemplate("Verify", {
 *   template: "verify_email",
 *   from: "Acme <no-reply@acme.com>",
 *   subject: "Verify your email",
 *   body: '<a href="{{ url }}">Verify your email</a>',
 *   urlLifetimeInSeconds: 86_400,
 * });
 * ```
 *
 * @resource
 * @product Emails
 */
export const EmailTemplate = Resource<EmailTemplate>("Auth0.EmailTemplate");

type Observed = Record<string, unknown>;

/** The fields a template holds, besides its name. */
const FIELDS = [
  "body",
  "from",
  "subject",
  "syntax",
  "enabled",
  "resultUrl",
  "urlLifetimeInSeconds",
  "includeEmailInRedirect",
] as const;

/**
 * The value that writes back a field the captured template did not have:
 * `null` clears the link settings, and Auth0's default for
 * `includeEmailInRedirect` is `true` (it rejects `null`). The other fields
 * are left as they are.
 */
const UNSET: Partial<Record<(typeof FIELDS)[number], unknown>> = {
  resultUrl: null,
  urlLifetimeInSeconds: null,
  includeEmailInRedirect: true,
};

/** The template's fields the props set, in Management API shape. */
const toBody = (props: EmailTemplateProps): Record<string, unknown> => {
  const body: Record<string, unknown> = {
    body: props.body,
    subject: props.subject,
    from: props.from ?? "",
    syntax: props.syntax ?? "liquid",
    enabled: props.enabled ?? true,
  };
  if (props.resultUrl !== undefined) body.resultUrl = props.resultUrl;
  if (props.urlLifetimeInSeconds !== undefined) {
    body.urlLifetimeInSeconds = props.urlLifetimeInSeconds;
  }
  if (props.includeEmailInRedirect !== undefined) {
    body.includeEmailInRedirect = props.includeEmailInRedirect;
  }
  return body;
};

/** A template's fields, to write it back later. */
const snapshot = (template: Observed): Record<string, unknown> =>
  Object.fromEntries(
    FIELDS.filter((field) => template[field] !== undefined && template[field] !== null).map(
      (field) => [field, template[field]],
    ),
  );

/** The template; `undefined` when it was never configured. */
const observe = (templateName: string) =>
  auth0.getEmailTemplate({ templateName }).pipe(
    Effect.map((template) => ({ ...template }) as Observed | undefined),
    Effect.catchTag("EmailTemplateNotFound", () => Effect.succeed(undefined)),
  );

const update = (templateName: string, body: Record<string, unknown>) =>
  auth0
    .updateEmailTemplate({ templateName, ...body } as auth0.UpdateEmailTemplateRequest)
    .pipe(Effect.map((template) => ({ ...template }) as Observed));

const toAttrs = (
  templateName: string,
  template: Observed,
  captured: Record<string, unknown> | null,
): EmailTemplateAttributes => ({
  template: templateName,
  body: template.body as string | undefined,
  subject: template.subject as string | undefined,
  from: template.from as string | undefined,
  syntax: template.syntax as string | undefined,
  enabled: template.enabled as boolean | undefined,
  resultUrl: (template.resultUrl ?? undefined) as string | undefined,
  urlLifetimeInSeconds: (template.urlLifetimeInSeconds ?? undefined) as number | undefined,
  includeEmailInRedirect: template.includeEmailInRedirect as boolean | undefined,
  captured,
});

export const EmailTemplateProvider = () =>
  Provider.succeed(EmailTemplate, {
    stables: ["template"],
    // One template per email and tenant: nuke never touches them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      // The email is the identity.
      if (news.template !== olds.template) return { action: "replace" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const templateName = output?.template ?? olds?.template;
      if (templateName === undefined) return undefined;
      const template = yield* observe(templateName);
      if (template === undefined) return undefined;
      // A keyed singleton has no owner to check.
      return toAttrs(
        templateName,
        template,
        output !== undefined ? output.captured : snapshot(template),
      );
    }),

    // Singletons are never listed: nuke never touches templates.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const templateName = news.template;
      const desired = toBody(news);

      // Observe, and capture the template the first time the stack sets it.
      let template = yield* observe(templateName);
      const captured =
        output !== undefined ? output.captured : template === undefined ? null : snapshot(template);

      // Ensure: create a template the tenant never configured. A
      // concurrent create answers 409: update the one that won.
      if (template === undefined) {
        const made = yield* auth0
          .createEmailTemplate({
            template: templateName,
            ...desired,
          } as auth0.CreateEmailTemplateRequest)
          .pipe(
            Effect.map((created) => ({ ...created }) as Observed),
            Effect.catchTag("EmailTemplateAlreadyExists", (conflict) =>
              observe(templateName).pipe(
                Effect.flatMap((found) =>
                  found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
                ),
              ),
            ),
          );
        template = made;
      }

      // Sync: PATCH the fields that differ.
      const changed = changedFields(template, desired);
      if (hasFields(changed)) template = yield* update(templateName, changed);
      return toAttrs(templateName, template, captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      const template = yield* observe(output.template);
      if (template === undefined) return;
      // No delete API: a template the tenant didn't have is disabled, so
      // Auth0 sends its default email again.
      if (output.captured === null) {
        if (template.enabled !== false) yield* update(output.template, { enabled: false });
        return;
      }
      // Write back the template captured before the stack set it.
      const restore: Record<string, unknown> = {};
      for (const field of FIELDS) {
        const want = output.captured[field] ?? UNSET[field];
        if (want === undefined) continue;
        if (!sameValue(template[field], want)) restore[field] = want;
      }
      if (hasFields(restore)) yield* update(output.template, restore);
    }),
  });

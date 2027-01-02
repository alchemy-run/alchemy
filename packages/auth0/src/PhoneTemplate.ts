import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { sameValue } from "./internal/Compare.ts";
import type { Providers } from "./Providers.ts";

/**
 * The message a phone template customizes: `otp_verify`, `otp_enroll`,
 * `change_password`, `blocked_account` or `password_breach`.
 */
export type PhoneTemplateType = auth0.PhoneTemplateNotificationTypeEnum;

export interface PhoneTemplateProps {
  /** The message this template customizes. Changing it replaces the resource. */
  type: PhoneTemplateType;
  /**
   * The SMS text (Liquid), e.g. `{{ code }} is your Acme code`.
   */
  text: string;
  /** What a voice call says (Liquid; `{{ pause }}` pauses). */
  voice: string;
  /**
   * The phone number the message comes from, instead of the
   * {@link PhoneProvider}'s default.
   */
  from?: string;
  /**
   * Whether the message is turned off.
   * @default false
   */
  disabled?: boolean;
}

export interface PhoneTemplateAttributes {
  /** ID of the customized template. */
  templateId: string;
  /** The message this template customizes. */
  type: string;
  /** The SMS text. */
  text: string | undefined;
  /** What a voice call says. */
  voice: string | undefined;
  /** The phone number the message comes from. */
  from: string | undefined;
  /** Whether the message is turned off. */
  disabled: boolean;
  /**
   * Whether this stack created the customized template. Destroying the
   * stack deletes it (Auth0 then sends its default message); a template
   * customized before the stack is written back to {@link captured}.
   */
  created: boolean;
  /** The pre-existing template's `content` and `disabled` before this stack changed them. */
  captured: Record<string, unknown> | undefined;
}

export type PhoneTemplate = Resource<
  "Auth0.PhoneTemplate",
  PhoneTemplateProps,
  PhoneTemplateAttributes,
  never,
  Providers
>;

/**
 * The text of one phone message Auth0 sends (an SMS and its voice-call
 * version): verification and enrollment codes, password change codes,
 * blocked-account and breached-password notices. The messages go through
 * the tenant's {@link PhoneProvider}.
 *
 * Each message type has one template per tenant, and Auth0 holds a
 * default for each. When the type has no customized template, the stack
 * creates one and destroying the stack deletes it, so Auth0 sends its
 * default again. A template customized before the stack is taken over:
 * the first deploy records it, and destroying the stack writes it back.
 * Changing `type` replaces the resource. `alchemy nuke` never touches
 * templates.
 *
 * @see https://auth0.com/docs/customize/phone-messages/customize-phone-messages
 *
 * ### Customizing a message
 * **Example:** The verification code SMS
 * ```typescript
 * yield* Auth0.PhoneTemplate("OtpVerify", {
 *   type: "otp_verify",
 *   text: "{{ code }} is your Acme verification code",
 *   voice: "Your Acme verification code is {{ pause }} {{ code }}",
 * });
 * ```
 *
 * **Example:** A message from a dedicated number
 * ```typescript
 * yield* Auth0.PhoneTemplate("Blocked", {
 *   type: "blocked_account",
 *   from: "+15555550123",
 *   text: "We blocked a suspicious login to your Acme account.",
 *   voice: "We blocked a suspicious login to your Acme account.",
 * });
 * ```
 *
 * @resource
 * @product Branding
 */
export const PhoneTemplate = Resource<PhoneTemplate>("Auth0.PhoneTemplate");

type Observed = auth0.GetPhoneTemplateResponseContent;

/** The template's content in Management API shape. */
const toContent = (props: PhoneTemplateProps) => ({
  ...(props.from !== undefined ? { from: props.from } : {}),
  body: { text: props.text, voice: props.voice },
});

/**
 * Whether the observed content is the desired one. Auth0 reports an empty
 * `from` as `""` or leaves it out.
 */
const sameContent = (
  observed: auth0.PhoneTemplateContent | undefined,
  desired: { from?: string; body?: auth0.PhoneTemplateBody },
) =>
  (observed?.from || undefined) === (desired.from || undefined) &&
  sameValue(observed?.body, desired.body) &&
  sameValue(desired.body, observed?.body);

/** The template with this ID; `undefined` when missing. */
const getTemplate = (id: string) =>
  auth0.getPhoneTemplate({ id }).pipe(
    Effect.map((template) => template as Observed | undefined),
    Effect.catchTag("PhoneTemplateNotFound", () => Effect.succeed(undefined)),
  );

/**
 * The customized template of a type; `undefined` when the type shows
 * Auth0's default (a default template has no ID).
 */
const getCustomized = (type: string) =>
  auth0
    .getPhoneTemplates({})
    .pipe(
      Effect.map(({ templates }) =>
        (templates ?? []).find((template) => template.type === type && template.id !== undefined),
      ),
    );

/** By the ID in state, else the type's customized template. */
const observe = Effect.fn(function* (templateId: string | undefined, type: string) {
  if (templateId !== undefined) {
    const byId = yield* getTemplate(templateId);
    if (byId !== undefined && byId.type === type) return byId;
  }
  return yield* getCustomized(type);
});

/** A template's content and state, to write back later. */
const snapshot = (template: Observed): Record<string, unknown> => ({
  disabled: template.disabled,
  content: {
    ...(template.content.from ? { from: template.content.from } : {}),
    body: template.content.body ?? {},
  },
});

const toAttrs = (
  template: Observed,
  created: boolean,
  captured: Record<string, unknown> | undefined,
): PhoneTemplateAttributes => ({
  templateId: template.id as string,
  type: template.type,
  text: template.content.body?.text,
  voice: template.content.body?.voice,
  from: template.content.from || undefined,
  disabled: template.disabled,
  created,
  captured,
});

export const PhoneTemplateProvider = () =>
  Provider.succeed(PhoneTemplate, {
    stables: ["type"],
    // One template per type and tenant: nuke never touches them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      // The type is the identity.
      if (news.type !== olds.type) return { action: "replace" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const type = output?.type ?? olds?.type;
      if (type === undefined) return undefined;
      const template = yield* observe(output?.templateId, type);
      if (template === undefined) return undefined;
      // A keyed singleton has no owner to check: one customized before the
      // stack is captured to write back.
      if (output !== undefined && output.templateId === template.id) {
        return toAttrs(template, output.created, output.captured);
      }
      return toAttrs(template, false, snapshot(template));
    }),

    // Singletons are never listed: nuke never touches templates.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const content = toContent(news);
      const disabled = news.disabled ?? false;

      // Observe: by the ID in state, else the type's customized template.
      let template = yield* observe(output?.templateId, news.type);
      let created = output?.created ?? false;
      let captured = output?.captured;

      // Ensure: customize the type when it shows Auth0's default.
      if (template === undefined) {
        const made = yield* auth0.createPhoneTemplate({
          type: news.type,
          disabled,
          content: { syntax: "liquid", ...content },
        });
        return toAttrs(made as Observed, true, undefined);
      }
      if (output === undefined || output.templateId !== template.id) {
        // Customized before the stack: write it back on delete.
        created = false;
        captured ??= snapshot(template);
      }

      // Sync: PATCH replaces the whole content (text and voice together,
      // `from` dropped when left out), so send it whole when it differs.
      if (!sameContent(template.content, content)) {
        template = (yield* auth0.updatePhoneTemplate({
          id: template.id as string,
          content,
          disabled,
        })) as Observed;
      } else if (template.disabled !== disabled) {
        template = (yield* auth0.updatePhoneTemplate({
          id: template.id as string,
          disabled,
        })) as Observed;
      }
      return toAttrs(template, created, captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (output.created) {
        // Deleting the customized template brings back Auth0's default.
        yield* auth0
          .deletePhoneTemplate({ id: output.templateId })
          .pipe(Effect.catchTag("PhoneTemplateNotFound", () => Effect.void));
        return;
      }
      const template = yield* getTemplate(output.templateId);
      if (template === undefined) return;
      const captured = output.captured as
        | { disabled?: boolean; content?: { from?: string; body?: auth0.PhoneTemplateBody } }
        | undefined;
      if (
        captured?.content?.body?.text === undefined ||
        captured.content.body.voice === undefined
      ) {
        // Nothing to write back: reset the template to Auth0's default text.
        yield* auth0
          .resetPhoneTemplate({ id: output.templateId })
          .pipe(Effect.catchTag("PhoneTemplateNotFound", () => Effect.void));
        return;
      }
      // Write back the template customized before the stack.
      const body: auth0.UpdatePhoneTemplateRequest = { id: output.templateId };
      if (!sameContent(template.content, captured.content)) body.content = captured.content;
      if (captured.disabled !== undefined && template.disabled !== captured.disabled) {
        body.disabled = captured.disabled;
      }
      if (body.content !== undefined || body.disabled !== undefined) {
        yield* auth0
          .updatePhoneTemplate(body)
          .pipe(Effect.catchTag("PhoneTemplateNotFound", () => Effect.void));
      }
    }),
  });

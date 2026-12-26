import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:phonetemplate", "live"];

/** The tenant's phone templates without their timestamps, by type. */
const templates = auth0
  .getPhoneTemplates({})
  .pipe(
    Effect.map(({ templates }) =>
      Object.fromEntries(
        (templates ?? []).map(({ created_at: _c, updated_at: _u, ...template }) => [
          template.type,
          template,
        ]),
      ),
    ),
  );

/**
 * The templates once the list shows `expected`: the list lags a change by
 * about a second.
 */
const settledTemplates = (expected: Record<string, unknown>) =>
  templates.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("500 millis"),
      until: (current) => JSON.stringify(current) === JSON.stringify(expected),
      times: 10,
    }),
  );

/** Whether the template with this ID is gone. */
const isGone = (id: string) =>
  auth0.getPhoneTemplate({ id }).pipe(
    Effect.map(() => false),
    Effect.catchTag("PhoneTemplateNotFound", () => Effect.succeed(true)),
  );

test.provider(
  "customize a message, update it, change its type, and bring back the defaults on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* templates;
      // A fresh tenant shows Auth0's defaults, which have no ID.
      expect(before.otp_enroll?.id).toBeUndefined();
      expect(before.change_password?.id).toBeUndefined();

      const first = yield* stack.deploy(
        Auth0.PhoneTemplate("Template", {
          type: "otp_enroll",
          from: "+15005550006",
          text: "{{ code }} is your Alchemy enrollment code",
          voice: "Your Alchemy enrollment code is {{ pause }} {{ code }}",
        }),
      );
      expect(first.created).toBe(true);
      expect(first.type).toEqual("otp_enroll");
      expect(first.disabled).toBe(false);
      const created = yield* auth0.getPhoneTemplate({ id: first.templateId });
      expect(created.content.from).toEqual("+15005550006");
      expect(created.content.body?.text).toEqual("{{ code }} is your Alchemy enrollment code");

      // Update in place: new text, no `from`, turned off.
      const second = yield* stack.deploy(
        Auth0.PhoneTemplate("Template", {
          type: "otp_enroll",
          text: "{{ code }} enrolls you in Alchemy",
          voice: "Your code is {{ pause }} {{ code }}",
          disabled: true,
        }),
      );
      expect(second.templateId).toEqual(first.templateId);
      const updated = yield* auth0.getPhoneTemplate({ id: first.templateId });
      expect(updated.disabled).toBe(true);
      expect(updated.content.from || undefined).toBeUndefined();
      expect(updated.content.body).toEqual({
        text: "{{ code }} enrolls you in Alchemy",
        voice: "Your code is {{ pause }} {{ code }}",
      });

      // A new type replaces the resource: the old type goes back to its default.
      const third = yield* stack.deploy(
        Auth0.PhoneTemplate("Template", {
          type: "change_password",
          text: "{{ code }} changes your Alchemy password",
          voice: "Your password change code is {{ pause }} {{ code }}",
        }),
      );
      expect(third.type).toEqual("change_password");
      expect(third.templateId).not.toEqual(first.templateId);
      expect(yield* isGone(first.templateId)).toBe(true);
      expect((yield* auth0.getPhoneTemplate({ id: third.templateId })).content.body?.text).toEqual(
        "{{ code }} changes your Alchemy password",
      );

      const provider = yield* Provider.findProvider(Auth0.PhoneTemplate);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* isGone(third.templateId)).toBe(true);
      expect(yield* settledTemplates(before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider(
  "take over a message customized before the stack and write it back on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* templates;
      expect(before.blocked_account?.id).toBeUndefined();
      // Customized out of band, before the stack.
      const foreign = yield* auth0.createPhoneTemplate({
        type: "blocked_account",
        disabled: false,
        content: {
          syntax: "liquid",
          from: "+15005550006",
          body: { text: "Foreign blocked notice", voice: "Foreign blocked notice" },
        },
      });
      const foreignId = foreign.id as string;
      // The list lags a create by about a second.
      yield* templates.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("500 millis"),
          until: (current) => current.blocked_account?.id === foreignId,
          times: 10,
        }),
      );

      const taken = yield* stack.deploy(
        Auth0.PhoneTemplate("Template", {
          type: "blocked_account",
          text: "Alchemy blocked a suspicious login",
          voice: "Alchemy blocked a suspicious login",
          disabled: true,
        }),
      );
      expect(taken.templateId).toEqual(foreignId);
      expect(taken.created).toBe(false);
      const changed = yield* auth0.getPhoneTemplate({ id: foreignId });
      expect(changed.disabled).toBe(true);
      expect(changed.content.body?.text).toEqual("Alchemy blocked a suspicious login");

      // Destroy writes the foreign template back instead of deleting it.
      yield* stack.destroy();
      const restored = yield* auth0.getPhoneTemplate({ id: foreignId });
      expect(restored.disabled).toBe(false);
      expect(restored.content.from).toEqual("+15005550006");
      expect(restored.content.body).toEqual({
        text: "Foreign blocked notice",
        voice: "Foreign blocked notice",
      });

      // The test's own out-of-band template.
      yield* auth0.deletePhoneTemplate({ id: foreignId });
      expect(yield* isGone(foreignId)).toBe(true);
      expect(yield* settledTemplates(before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

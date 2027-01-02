import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:promptcustomtext", "live"];

/** The prompt's custom text in a language, as Auth0 holds it. */
const textOf = (prompt: string, language: string) =>
  auth0.getCustomTextByLanguage({ prompt, language }).pipe(Effect.map((text) => ({ ...text })));

test.provider(
  "set a prompt's custom text, update it, move it to another language, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const beforeEn = yield* textOf("login", "en");
      const beforeFr = yield* textOf("login", "fr");

      const first = yield* stack.deploy(
        Auth0.PromptCustomText("LoginText", {
          prompt: "login",
          language: "en",
          text: { login: { title: "Welcome to Alchemy", description: "Log in to ${clientName}" } },
        }),
      );
      expect(first.captured).toEqual(beforeEn);
      expect(yield* textOf("login", "en")).toEqual({
        login: { title: "Welcome to Alchemy", description: "Log in to ${clientName}" },
      });

      // Update in place: the text replaces the custom text as a whole.
      yield* stack.deploy(
        Auth0.PromptCustomText("LoginText", {
          prompt: "login",
          language: "en",
          text: { login: { title: "Hello again" } },
        }),
      );
      expect(yield* textOf("login", "en")).toEqual({ login: { title: "Hello again" } });

      // Another language replaces the resource: French is set, English restored.
      const moved = yield* stack.deploy(
        Auth0.PromptCustomText("LoginText", {
          prompt: "login",
          language: "fr",
          text: { login: { title: "Bienvenue" } },
        }),
      );
      expect(moved.language).toEqual("fr");
      expect(yield* textOf("login", "fr")).toEqual({ login: { title: "Bienvenue" } });
      expect(yield* textOf("login", "en")).toEqual(beforeEn);

      const provider = yield* Provider.findProvider(Auth0.PromptCustomText);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* textOf("login", "fr")).toEqual(beforeFr);
      expect(yield* textOf("login", "en")).toEqual(beforeEn);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

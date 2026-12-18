import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { effectModel } from "../../../nanocode/src/internal/effectModel.ts";
import { Vision, vision, draw } from "./fixtures/Vision.ts";

describe("Effect model forwarding", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect("streams the logical model through its round middleware", () =>
    Effect.gen(function* () {
      const original = yield* Vision;
      let rounds = 0;
      const model: typeof original = {
        ...original,
        round: (actor) => (effect) => {
          expect(actor).toEqual({ owner: "ada" });
          rounds++;
          return original.round(actor)(effect);
        },
      };
      const request = new Request("https://internal/model", {
        method: "POST",
        body: JSON.stringify({ model: "logical", messages: [{ role: "user", content: "hello" }] }),
      });
      const response = yield* effectModel(request, model, { owner: "ada" }, "logical");
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.text());
      expect(body).toContain('"model":"logical"');
      expect(body).toContain("event: message_stop");
      expect(rounds).toBe(1);
      expect(
        (yield* effectModel(
          new Request("https://internal/model", { method: "POST", body: "{" }),
          model,
          undefined,
          "logical",
        )).status,
      ).toBe(400);
      expect(
        (yield* effectModel(
          new Request("https://internal/model", {
            method: "POST",
            body: JSON.stringify({ model: "other", messages: [] }),
          }),
          model,
          undefined,
          "logical",
        )).status,
      ).toBe(400);
      expect(
        (yield* effectModel(new Request("https://internal/warm"), model, undefined, "logical"))
          .status,
      ).toBe(204);
      expect(
        (yield* effectModel(new Request("https://internal/socket"), model, undefined, "logical"))
          .status,
      ).toBe(404);
    }).pipe(Effect.provide([vision(draw), RuntimeContext.phantom])),
  );
});

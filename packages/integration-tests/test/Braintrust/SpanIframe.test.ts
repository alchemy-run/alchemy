import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as SpanIframes from "@distilled.cloud/braintrust/span_iframes";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust SpanIframe",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("iframe-proj", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.SpanIframe("Iframe", {
            project_id: project.id,
            name: "Trace Inspector",
            url: "https://example.com/inspector",
            description: "Initial iframe",
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* SpanIframes.getSpanIframeBySpanIframeId({
        span_iframe_id: created.id,
      });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.SpanIframe("Iframe", {
            project_id: project.id,
            name: "Trace Inspector",
            url: "https://example.com/inspector-v2",
            description: "Updated iframe",
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.url).toBe("https://example.com/inspector-v2");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:span-iframe", "live"],
    timeout: 90_000,
  },
);

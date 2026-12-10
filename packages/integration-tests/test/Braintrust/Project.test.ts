import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Projects from "@distilled.cloud/braintrust/projects";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { logLevel, test, testName } from "./helpers.ts";

test.provider(
  "create, update, list, lookup, and delete a Braintrust Project",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("project", stack.stage);

      const created = yield* stack.deploy(
        Braintrust.Project("TestProject", {
          name,
          description: "Initial project description",
        }),
      );
      expect(created.id).toBeTruthy();
      expect(created.name).toBe(name);

      // Out-of-band verification via distilled SDK
      const fetched = yield* Projects.getProjectByProjectId({ project_id: created.id });
      expect(fetched.id).toBe(created.id);
      expect(fetched.name).toBe(name);

      // List & lookup verification
      const provider = yield* Provider.findProvider(Braintrust.Project);
      const all = yield* provider.list();
      expect(all.some((p) => p.id === created.id)).toBe(true);

      const lookedUp = yield* provider.lookup!({ name });
      expect(lookedUp?.id).toBe(created.id);

      // Update in-place
      const updated = yield* stack.deploy(
        Braintrust.Project("TestProject", {
          name,
          description: "Updated project description",
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated project description");

      yield* stack.destroy();

      // Verify deleted (Braintrust returns 403 ResourceNotFound for deleted projects)
      const gone = yield* Projects.getProjectByProjectId({ project_id: created.id }).pipe(
        Effect.catchTag("ResourceNotFound", () => Effect.undefined),
      );
      expect(gone).toBeUndefined();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:project", "live"],
    timeout: 90_000,
  },
);

import * as Depot from "@alchemy.run/depot";
import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Projects from "@distilled.cloud/depot/projects";
import * as Actions from "@distilled.cloud/github/actions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { Build } from "../src/Build.ts";

const token = process.env.DEPOT_TEST_TOKEN ?? "";
const organizationId = process.env.DEPOT_TEST_ORG_ID ?? "";
const githubToken = process.env.DEPOT_TEST_GITHUB_TOKEN ?? "";
const owner = process.env.DEPOT_TEST_GITHUB_OWNER ?? "";
const repository = process.env.DEPOT_TEST_GITHUB_REPOSITORY ?? "";
const variableName = "ALCHEMY_DEPOT_TEST_PROJECT_ID";

const { test } = Test.make({
  providers: Layer.mergeAll(
    Depot.providers().pipe(Layer.provide(Depot.fromToken(Redacted.make(token), organizationId))),
    GitHub.providers(),
    GitHub.fromToken(githubToken),
  ),
});

test.provider.skipIf(!(token && organizationId && githubToken && owner && repository))(
  "authorize a GitHub repository to build on Depot",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { projectId } = yield* stack.deploy(Build(owner, repository, variableName));
      const variable = yield* Actions.getRepoVariable({
        owner,
        repo: repository,
        name: variableName,
      });
      expect(variable.value).toBe(projectId);
      const { trustPolicies } = yield* Projects.listTrustPolicies({ projectId });
      expect(
        trustPolicies.some(
          (policy) =>
            policy.github?.repositoryOwner === owner && policy.github?.repository === repository,
        ),
      ).toBe(true);
      yield* stack.destroy();
      const deletedVariable = yield* Actions.getRepoVariable({
        owner,
        repo: repository,
        name: variableName,
      }).pipe(Effect.flip);
      expect(deletedVariable._tag).toBe("NotFound");
      const deleted = yield* Projects.getProject({ projectId }).pipe(Effect.flip);
      expect(deleted._tag).toBe("DepotNotFound");
    }),
  { timeout: 90_000 },
);

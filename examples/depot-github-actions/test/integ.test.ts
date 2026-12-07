import * as Depot from "@alchemy.run/depot";
import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Projects from "@distilled.cloud/depot/projects";
import * as Actions from "@distilled.cloud/github/actions";
import { adopt } from "alchemy/AdoptPolicy";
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
      const location = { owner, repo: repository, name: variableName };
      yield* Effect.acquireUseRelease(
        Actions.createRepoVariable({ ...location, value: "existing" }),
        () =>
          Effect.gen(function* () {
            const build = Build(owner, repository, variableName);
            const refused = yield* stack.deploy(build).pipe(Effect.flip);
            expect(refused).toMatchObject({ _tag: "OwnedBySomeoneElse" });
            yield* stack.destroy();
            expect((yield* Actions.getRepoVariable(location)).value).toBe("existing");

            const original = { ...location, name: `${variableName}_ORIGINAL` };
            yield* stack.deploy(
              GitHub.Variable("ProjectId", {
                owner,
                repository,
                name: original.name,
                value: "managed",
                requireAdoption: true,
              }),
            );
            const moveRefused = yield* stack.deploy(build).pipe(Effect.flip);
            expect(moveRefused).toMatchObject({ _tag: "OwnedBySomeoneElse" });
            expect((yield* Actions.getRepoVariable(original)).value).toBe("managed");
            yield* stack.destroy();
            expect((yield* Actions.getRepoVariable(location)).value).toBe("existing");

            const { projectId } = yield* stack.deploy(build.pipe(adopt(true)));
            expect((yield* Actions.getRepoVariable(location)).value).toBe(projectId);
            const { trustPolicies } = yield* Projects.listTrustPolicies({ projectId });
            expect(
              trustPolicies.some(
                (policy) =>
                  policy.github?.repositoryOwner === owner &&
                  policy.github?.repository === repository,
              ),
            ).toBe(true);
            yield* stack.destroy();
            const deletedVariable = yield* Actions.getRepoVariable(location).pipe(Effect.flip);
            expect(deletedVariable._tag).toBe("NotFound");
            const deleted = yield* Projects.getProject({ projectId }).pipe(Effect.flip);
            expect(deleted._tag).toBe("DepotNotFound");
          }),
        () =>
          Actions.deleteRepoVariable(location).pipe(Effect.catchTag("NotFound", () => Effect.void)),
      );
    }),
  { timeout: 90_000 },
);

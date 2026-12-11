import * as GitHub from "@alchemy.run/github";
import { config } from "@alchemy.run/github/Credentials";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import { mockGitHub, scopedToOwner } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Creating a real repository + variable requires an owner the token can
// write to — the dedicated test org (never a real one). Set
// GITHUB_TEST_OWNER="" to skip.
const owner = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
const repo = process.env.GITHUB_TEST_REPOSITORY ?? "test-repo";

const variables = new Map<string, string>();
let rejectCreate = false;
const { test: offline } = Test.make({
  providers: mockGitHub(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const address = url.pathname.toLowerCase();
    switch (init?.method) {
      case "POST": {
        if (rejectCreate) return Response.json({ message: "Forbidden" }, { status: 403 });
        const { name, value } = JSON.parse(String(init.body));
        variables.set(`${address}/${String(name).toLowerCase()}`, value);
        return new Response(null, { status: 201 });
      }
      case "DELETE":
        if (variables.delete(address)) return new Response(null, { status: 204 });
        break;
      case "GET": {
        const value = variables.get(address);
        if (value !== undefined) {
          return Response.json({
            name: address.split("/").at(-1),
            value,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          });
        }
        break;
      }
      default:
        throw new Error(`Unexpected GitHub request: ${init?.method} ${address}`);
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  }).pipe(
    Layer.provideMerge(GitHub.providers({ baseUrl: "github.com" })),
    Layer.merge(
      Layer.succeed(
        GitHub.Credentials,
        Effect.succeed(config(Redacted.make("test-token"), "https://API.GITHUB.COM:443")),
      ),
    ),
  ),
});

offline.provider(
  "refuse to roll back a GitHub variable move while its original address awaits cleanup",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (name: string, baseUrl?: string) =>
        stack.deploy(
          GitHub.Variable("Variable", {
            owner: "Fixture",
            repository: "App",
            name,
            value: "managed",
            requireAdoption: true,
            baseUrl,
          }).pipe(adopt(true)),
        );
      const original = "/repos/fixture/app/actions/variables/current";
      yield* deploy("CURRENT");
      rejectCreate = true;
      expect((yield* deploy("NEXT").pipe(Effect.flip))._tag).toBe("Forbidden");
      rejectCreate = false;

      const rollback = () => deploy("current", "https://api.github.com").pipe(Effect.flip);
      expect((yield* rollback())._tag).toBe("ReplacementIdentityPendingCleanup");
      expect(variables.get(original)).toBe("managed");
      variables.delete(original);
      expect((yield* rollback())._tag).toBe("ReplacementIdentityPendingCleanup");
      expect(variables.has(original)).toBe(false);

      yield* deploy("NEXT");
      yield* deploy("CURRENT");
      expect(variables.get(original)).toBe("managed");
      yield* stack.destroy();
      expect(variables.size).toBe(0);
    }),
  { tags: ["provider:github", "unit"] },
);

test.provider.skipIf(!owner)(
  "list enumerates the deployed variable",
  (stack) =>
    Effect.gen(function* () {
      // Clean up any leftovers from a previous run before deploying.
      yield* stack.destroy();

      yield* stack.deploy(
        Effect.gen(function* () {
          // `Repository` defaults to `retain`, so we intentionally do NOT pipe
          // `destroy()` here: the test only needs a repo to host the variable,
          // and deleting it would require `delete_repo`/admin rights. The repo
          // is created once and reused (reconcile is idempotent).
          const repository = yield* GitHub.Repository("Repo", {
            owner,
            name: repo,
            description: "alchemy-effect variable list test",
            visibility: "private",
            autoInit: true,
          });

          return yield* GitHub.Variable("Variable", {
            owner,
            // Use the known repo name; reference a repository output in `value`
            // so the engine orders this resource after the repository exists.
            repository: repo,
            name: "ALCHEMY_LIST_TEST",
            value: repository.fullName,
          });
        }),
      );

      // Resolve the provider with the typed helper so `list()`'s element type
      // is the resource's `Attributes` (no `any`).
      const provider = yield* Provider.findProvider(GitHub.Variable);
      const all = yield* provider.list().pipe(scopedToOwner(owner));

      // `list()` enumerates variables across repositories in the test org.
      // The variable we just deployed guarantees at least one row. The
      // resource's `Attributes` only exposes `updatedAt`, so we assert presence
      // by the enumeration being non-empty (it cannot key on a specific name).
      expect(all.length).toBeGreaterThan(0);
      expect(all.every((v) => typeof v.updatedAt === "string")).toBe(true);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:github", "provider:github:repository", "provider:github:variable", "live"],
    timeout: 180_000,
  },
);

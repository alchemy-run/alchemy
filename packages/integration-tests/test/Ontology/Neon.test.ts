import { Branch } from "@alchemy.run/neon/Branch";
import { Project } from "@alchemy.run/neon/Project";
import { providers } from "@alchemy.run/neon/Providers";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { PgClient } from "@effect/sql-pg";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { runCases } from "./relational.ts";

const { test } = Test.make({ providers: providers() });

test.provider(
  "Neon answers every store case as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const branch = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Project("OntologyProject", { region: "aws-us-east-2" });
          return yield* Branch("OntologyBranch", { project });
        }),
      );
      const failed = yield* runCases.pipe(
        Effect.provide(
          PgClient.layer({ url: Redacted.make(branch.connectionUri), maxConnections: 2 }),
        ),
      );
      expect(failed).toEqual([]);
      yield* stack.destroy();
    }),
  { tags: ["provider:neon", "provider:neon:branch", "live"], timeout: 600_000 },
);

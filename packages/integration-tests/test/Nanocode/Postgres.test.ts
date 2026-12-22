import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

const url = process.env.NANOCODE_POSTGRES_URL;

describe("Nanocode PostgreSQL", { tags: ["local", "provider:nanocode"] }, () => {
  test.effect.skipIf(!url)(
    "native PostgreSQL gates survive a Node restart and fence competing writers",
    () =>
      Effect.promise(async () => {
        const id = crypto.randomUUID();
        const script = fileURLToPath(new URL("./fixtures/PostgresSession.ts", import.meta.url));
        for (const phase of ["first", "second"])
          await promisify(execFile)("node", [script, id, phase], { timeout: 10000 });
      }),
    { timeout: 25000 },
  );

  test.effect.skipIf(!url)(
    "PostgreSQL resumes a harness and rejects stale session deletion",
    () =>
      Effect.promise(async () => {
        const script = fileURLToPath(new URL("./fixtures/PostgresHarness.ts", import.meta.url));
        await promisify(execFile)("node", [script], { timeout: 20000 });
      }),
    { timeout: 25000 },
  );

  test.effect.skipIf(!url)(
    "a PostgreSQL Effect Cluster alarm finishes an interrupted Nanocode turn exactly once",
    () =>
      Effect.promise(async () => {
        const script = fileURLToPath(new URL("./fixtures/ClusterFailover.ts", import.meta.url));
        await promisify(execFile)("node", [script], { timeout: 60000 });
      }),
    { timeout: 75000 },
  );
});

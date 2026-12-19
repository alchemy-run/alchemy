import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "@effect/vitest";

// How much of `effect` the engine runs is written down (`scripts/compat.json`), function by
// function. A function that stops running, or one that newly runs and is not written down,
// fails here: `pnpm compat --write` writes it down again, and `pnpm compat` says what is next.

it("what the engine runs of effect is what is written down", () => {
  const run = () =>
    execFileSync(
      process.execPath,
      [
        "--experimental-transform-types",
        "--disable-warning=ExperimentalWarning",
        fileURLToPath(new URL("../scripts/compat.ts", import.meta.url)),
        "--check",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  let said = "";
  try {
    run();
  } catch (error) {
    said = String((error as { stderr?: unknown }).stderr ?? error);
  }
  expect(said).toBe("");
}, 60_000);

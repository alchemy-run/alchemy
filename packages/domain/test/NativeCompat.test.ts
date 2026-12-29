import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "@effect/vitest";

/** What a script of this package says on its way out: nothing, where all is as written down. */
const said = (script: string): string => {
  try {
    execFileSync(
      process.execPath,
      [
        "--experimental-transform-types",
        "--disable-warning=ExperimentalWarning",
        fileURLToPath(new URL(`../scripts/${script}.ts`, import.meta.url)),
        "--check",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return "";
  } catch (error) {
    return String((error as { stderr?: unknown }).stderr ?? error);
  }
};

// How much of `effect` the engine runs is written down (`scripts/compat.json`), function by
// function. A function that stops running, or one that newly runs and is not written down,
// fails here: `pnpm compat --write` writes it down again, and `pnpm compat` says what is next.
it("what the engine runs of effect is what is written down", () => {
  expect(said("compat")).toBe("");
}, 60_000);

// The engine runs the library's own code, taken from the `effect` that is installed when
// it is built, and what had to be written otherwise (`crates/symbolic/ports`). Each function
// is held to the source it was written from (`scripts/ports.json`): when `effect` is
// upgraded and writes one otherwise, this fails and names it, so that it is read again and
// held to the tests before `pnpm ports --write` writes the new source down. And it fails
// where a port writes a function exactly as the library does: none of the library's own
// code is kept in this repository.
it("each function the engine runs is still written as the library writes it", () => {
  expect(said("ports")).toBe("");
}, 60_000);

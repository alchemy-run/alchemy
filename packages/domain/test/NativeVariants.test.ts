import * as fs from "node:fs";
import * as os from "node:os";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { generate } from "../bench/corpus/gen.ts";
import { variants } from "./support/variants.ts";

// Every fixture model, and a number of models written at random from a seed, each as it is
// and written a little otherwise several times over, and each of those checked twice: once
// with proofs, once by a search alone. Nobody wrote these models, so
// nothing here says how a rule of one should stand. What is held is that the two agree: a
// rule a proof settles is one no search breaks. And how each rule stood is written down, so
// a proof that is lost, or one that is newly had, is seen.

const dir = new URL("./fixtures/", import.meta.url);
const made = new URL("./fixtures/.variants/", import.meta.url);

/**
 * How many variants of each file. `VARIANTS=20` tries more of them: how those stand is not
 * written down here, so only that a proof and a search agree is held, unless
 * `VARIANTS_WRITTEN` names a file of its own to write them down in and hold them against.
 */
const EACH = Number(process.env.VARIANTS ?? 6);
const written =
  process.env.VARIANTS_WRITTEN ??
  (process.env.VARIANTS === undefined
    ? new URL("./fixtures/variants.json", import.meta.url)
    : undefined);
/**
 * How many are checked at once. An engine takes every processor by itself, and more of them
 * leave none for the tests beside this one: only where each is held to one thread, as
 * `coverage.sh` does, is there room for as many as there are processors.
 */
const AT_ONCE =
  process.env.RAYON_NUM_THREADS === "1" ? Math.max(4, os.availableParallelism() - 2) : 4;
/** How far a search of one goes. */
const LIMIT = 20_000;
/**
 * The ways of proving a rule of the model, each tried by itself as well: one that proves
 * what another does too is otherwise never seen to fail.
 */
const ALONE = ["whole", "each", "across", "tally", "earned", "settled", "kinds", "found"];
/** How many models are written at random, beside the fixtures: seeds from one up. */
const GENERATED = 20;

const seedOf = (name: string) => {
  let hash = 2166136261;
  for (const letter of name) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  return hash >>> 0;
};

/** One letter for how a rule stands. */
const letter: Record<string, string> = {
  proved: "p",
  checked: "c",
  broken: "b",
  reached: "r",
  unreached: "u",
  skipped: "s",
};

interface Loaded {
  readonly models: ReadonlyArray<readonly [string, object, ReadonlyArray<unknown>]>;
}

/** The models a file exports that an Api serves, or why it could not be loaded. */
const load = (path: string): Promise<Loaded | undefined> =>
  import(path).then(
    (module: Record<string, unknown>) => ({
      models: Object.entries(module).flatMap(([name, model]) => {
        if (
          typeof model !== "function" ||
          typeof (model as { modelName?: unknown }).modelName !== "string" ||
          !Array.isArray((model as { aggregates?: unknown }).aggregates)
        )
          return [];
        const apis = Object.values(module).filter(
          (value) => typeof value === "function" && (value as { model?: unknown }).model === model,
        );
        return apis.length === 0 ? [] : [[name, model, apis] as const];
      }),
    }),
    // A variant that is no model any more, as one whose events no command records.
    () => undefined,
  );

it.effect(
  "a proof and a search agree on every fixture model written a little otherwise",
  () =>
    Effect.gen(function* () {
      fs.mkdirSync(made, { recursive: true });
      // Each file by its name: where it is, and what it says. A model written at random
      // is nowhere until it is written beside the variants.
      const files: Array<readonly [string, string, string | undefined]> = fs
        .readdirSync(dir)
        // `NativeFeedback.test.ts` writes a `<model>.pinned.ts` beside the fixtures for as long
        // as it checks it: it is no fixture, and a run that lists the files then must not see it.
        .filter((name) => name.endsWith(".ts") && !name.endsWith(".pinned.ts"))
        .sort()
        .map((name) => [name, fs.readFileSync(new URL(name, dir), "utf8"), "./"] as const);
      for (let seed = 1; seed <= GENERATED; seed++) {
        const { source, meta } = generate(seed);
        files.push([`${meta.model}.model.ts`, source, undefined]);
      }
      const wrong: Array<string> = [];
      const stands: Record<string, string> = {};
      let proved = 0;
      let broken = 0;
      const judged = yield* Effect.forEach(
        files,
        ([file, source]) =>
          Effect.gen(function* () {
            const out: Array<readonly [string, string, ReadonlyArray<string>]> = [];
            // The file as it was written comes first: a file with no model an Api serves
            // has none written otherwise either.
            const all = [{ what: "as written", source }, ...variants(source, EACH, seedOf(file))];
            for (let at = 0; at < all.length; at++) {
              const variant = all[at]!;
              const name = file.replace(/\.ts$/, `.${at}.ts`);
              const path = new URL(name, made);
              // A file beside the fixtures is one directory further from what it imports.
              fs.writeFileSync(path, variant.source.replaceAll(' from "./', ' from "../'));
              const loaded = yield* Effect.promise(() => load(path.pathname));
              if (at === 0 && (loaded?.models.length ?? 0) === 0) return out;
              for (const [model, value, apis] of loaded?.models ?? []) {
                const check = (proofs: boolean) =>
                  Native.check(value as never, {
                    source: path,
                    apis: apis as never,
                    limit: LIMIT,
                    proofs,
                    // Whole numbers are taken as exact: most fixtures take any whole number,
                    // and no way of proving would be tried on them otherwise. What is not
                    // proved without that is held to in NativeCorpus, which does not say this.
                    exact: true,
                    // Each way of proving is tried by itself in the same run: what it proves
                    // is held against the search.
                    ...(proofs ? { alone: ALONE } : {}),
                  }).pipe(
                    Effect.catchTag("NativeError", (error) =>
                      Effect.succeed({ failed: error.reason } as const),
                    ),
                  );
                const proof = yield* check(true);
                const search = yield* check(false);
                const key = `${file} ${model} (${variant.what})`;
                if ("failed" in proof || "failed" in search) {
                  // What one refuses to read the other refuses too.
                  out.push([
                    key,
                    "failed" in proof ? "not read" : "read",
                    "failed" in proof === "failed" in search
                      ? []
                      : [`${key}: only one of the two runs reads it`],
                  ]);
                  continue;
                }
                const found = new Map(search.rules.map((rule) => [rule.name, rule]));
                // The engine looks at what it proved again, and says so where it was wrong.
                const refuted = (proof.refuted ?? []).map((text) => `${key}: ${text}`);
                const disagree = proof.rules.flatMap((rule) => {
                  const other = found.get(rule.name);
                  return rule.standing === "proved" && other?.standing === "broken"
                    ? [
                        `${key} ${rule.name}: proved, and a search breaks it by ${(other.trace ?? []).map((step) => step.trim()).join(" ; ")}`,
                      ]
                    : [];
                });
                // Each way of proving by itself: what it proves is no more than all of them
                // do together, and nothing a search breaks.
                const alone: Array<string> = [];
                for (const pass of ALONE) {
                  const only = new Set(proof.alone?.[pass]);
                  let stood = "";
                  for (const rule of proof.rules) {
                    const held = only.has(rule.name);
                    stood += held ? "p" : ".";
                    if (held && found.get(rule.name)?.standing === "broken")
                      disagree.push(
                        `${key} ${rule.name}: proved by \`${pass}\` alone, and a search breaks it`,
                      );
                  }
                  if (stood.includes("p")) alone.push(`${pass} ${stood}`);
                }
                // A search cut short stops wherever its workers had got to: of one that did
                // not end, only what was proved is the same every time.
                const ended = proof.complete && search.complete;
                out.push([
                  key,
                  [
                    proof.rules
                      .map((rule) =>
                        ended || rule.standing === "proved" ? letter[rule.standing] : ".",
                      )
                      .join(""),
                    ...alone,
                  ].join(" | "),
                  [...refuted, ...disagree],
                ]);
              }
            }
            return out;
          }),
        { concurrency: AT_ONCE },
      );
      for (const [key, stood, disagree] of judged.flat()) {
        stands[key] = stood;
        wrong.push(...disagree);
        const all = stood.split(" | ")[0]!;
        proved += all.split("p").length - 1;
        broken += all.split("b").length - 1;
      }
      expect(wrong, "a proof says one thing and a search another").toEqual([]);
      if (written !== undefined) {
        if (process.env.UPDATE_STANDINGS === "1")
          fs.writeFileSync(written, `${JSON.stringify(stands, null, 2)}\n`);
        expect(stands, "set UPDATE_STANDINGS=1 to write down how the rules now stand").toEqual(
          JSON.parse(fs.readFileSync(written, "utf8")),
        );
      }
      // Enough of them are proved, and enough broken, for both to have been tried.
      expect(proved).toBeGreaterThan(300);
      expect(broken).toBeGreaterThan(300);
    }).pipe(Effect.provide(NodeServices.layer)),
  // Some minutes under coverage on a slow runner: past this, something got much slower.
  1_500_000,
);

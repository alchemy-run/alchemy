import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { type AnExternal, replay, walks } from "./support/real.ts";

// Every model among the fixtures, checked by the engine and then run for real: in memory,
// many times over, sending the commands the engine says it sent. What the engine says of a
// rule is held against what the real runs find. A rule it proved, or checked through every
// model its values reach, is one no real run may break.

const dir = new URL("./fixtures/", import.meta.url);
const standings = new URL("./fixtures/standings.json", import.meta.url);

/**
 * The models not run for real yet, and what each still needs. A model that leaves this list
 * is one the engine's answers are now held against real runs of.
 */
const notRun: Record<string, string> = {
  // A stand-in for an AI process hosted elsewhere: a service nothing in the fixture builds.
  "Concierge.Concierge": "needs Concierge/Helper",
  // A model written wrong on purpose: it is not one a platform starts.
  "Vault.Tampering":
    "Cause([Die(DefinitionError: DropDeposits changes events Slips is given, and Slip",
};

/**
 * What the engine says breaks a rule, or reaches what a model says can happen, that the
 * real model does not when it is sent the same: each has to be here, with why.
 */
const notConfirmed: ReadonlyArray<string> = [
  // Two policies react to one event, and the rule breaks where the bonus is given before the
  // award. The engine runs what reacts at the same time in every order, as a platform can;
  // the platform in memory runs them in the one order they are declared in.
  'Tally.Tally AnOpenRoundScoresTwo: the engine says broken and the real model Held by OpenRound {"_tag":"OpenRound","id":"round-1"} ; ↳ Bonus ; ↳ Award',
  // An attendant reads how many came to a hall, from a view. A platform gives the view each
  // event a moment after it is recorded, and gives the attendant the same event by itself,
  // in either order: the engine takes both, and the platform in memory gives the view its
  // event first, every time. With both patrons counted before either is seen to, both are
  // turned away: it does not follow that one. The other way, where each attendant reads a
  // count that is behind and two are seated, it does, and that is confirmed.
  'Foyer.Foyer AHallThatHadPatronsSeatedOne: the engine says broken and the real model Held by ComeIn {"_tag":"ComeIn","hall":"turnstile-1","id":"patron-1"} ; ComeIn {"_tag":"ComeIn","hall":"turnstile-1","id":"patron-2"} ; ⟳ Turnstile catches up ; ↳ Attendant reads Turnstile ; ↳ Attendant ; ↳ Attendant reads Turnstile ; ↳ Attendant',
  'Usher.Theatre AHallThatHadGuestsSeatedOne: the engine says broken and the real model Held by Arrive {"_tag":"Arrive","hall":"doors-1","id":"guest-1"} ; Arrive {"_tag":"Arrive","hall":"doors-1","id":"guest-2"} ; ⟳ Doors catches up ; ↳ Usher reads Doors ; ↳ Usher ; ↳ Usher reads Doors ; ↳ Usher',
  // Two reactions to two callers, each looking before either acts. The platform in memory
  // ends the first before it begins the second.
  'Turns.Gapped ARoomIsTakenOnce: the engine says broken and the real model Held by Ask {"_tag":"Ask","id":"visitor-1","room":"room-1"} ; ↳ Gap reads Room ; Ask {"_tag":"Ask","id":"visitor-2","room":"room-1"} ; ↳ Gap reads Room ; ↳ Gap ; ↳ Gap ; ↳ Gap ; ↳ Gap',
  // Two cards of one dealer, each under a key of its own: the second is shown first. The
  // platform in memory gives a policy what one instance recorded in order, whatever its keys.
  'Turns.OutOfOrder NoCardComesBack: the engine says broken and the real model Held by Deal {"_tag":"Deal","card":1,"id":"table-1"} ; Deal {"_tag":"Deal","card":1,"id":"table-1"} ; ↳ Scattered ; ↳ Scattered',
];

/** The kinds of reason a rule left checked gives: `Native.Why["reason"]`, less what a search says. */
const REASONS: ReadonlyArray<string> = [
  "not-inductive",
  "schema-not-kept",
  "starts-false",
  "not-followed",
  "order-matters",
  "unbounded-whole-number",
  "solver-gave-up",
];

interface Judged {
  readonly model: string;
  readonly notRun?: string;
  readonly wrong: ReadonlyArray<string>;
  /** The rules left checked that do not say why they are not proved. */
  readonly silent?: ReadonlyArray<string>;
  /**
   * Everything the engine says of the model that is the same every time: how each rule
   * stands and why one is not proved, how many models a search that ended went through,
   * and what it did not run, left out or took for granted.
   */
  readonly stands?: Record<string, string | number | ReadonlyArray<string>>;
  readonly judged: number;
  /** The sequences the engine reported that the real model was sent, and how each ended. */
  readonly replayed: ReadonlyArray<string>;
}

it.effect(
  "what the engine says of every fixture model is what real runs of it find",
  () =>
    Effect.gen(function* () {
      const files = fs
        .readdirSync(dir)
        .filter((name) => name.endsWith(".model.ts"))
        .sort();
      const out: Array<Judged> = [];
      const unnamed: Array<string> = [];
      // Every external system a fixture declares, by the name a model asks for it by.
      const systems = new Map<string, AnExternal>();
      for (const file of files) {
        const all = (yield* Effect.promise(() => import(new URL(file, dir).pathname))) as Record<
          string,
          unknown
        >;
        for (const value of Object.values(all)) {
          if (
            typeof value === "function" &&
            (value as { kind?: unknown }).kind === "ExternalSystem"
          )
            systems.set(
              (value as unknown as AnExternal).systemName,
              value as unknown as AnExternal,
            );
        }
      }
      for (const file of files) {
        const source = new URL(file, dir);
        const module = (yield* Effect.promise(() => import(source.pathname))) as Record<
          string,
          unknown
        >;
        const models = Object.entries(module).filter(
          (entry): entry is [string, { readonly modelName: string }] =>
            typeof entry[1] === "function" &&
            typeof (entry[1] as { modelName?: unknown }).modelName === "string" &&
            Array.isArray((entry[1] as { aggregates?: unknown }).aggregates),
        );
        for (const [name, model] of models) {
          const apis = Object.values(module).filter(
            (value) =>
              typeof value === "function" && (value as { model?: unknown }).model === model,
          );
          // A model no Api serves is one nothing is sent to.
          if (apis.length === 0) continue;
          const id = `${file.replace(".model.ts", "")}.${name}`;
          // A model that asks an external system is checked, and run, with it answered: each
          // one a run stops for the want of is given, and both are had again.
          const externals: Array<AnExternal> = [];
          const judge = () =>
            Effect.gen(function* () {
              const report = yield* Native.check(model as never, {
                source,
                apis: apis as never,
                limit: 300_000,
                externals,
              }).pipe(
                Effect.catchTag("NativeError", (error) =>
                  Effect.succeed({
                    failed: `the engine does not read it: ${error.reason}`,
                  } as const),
                ),
              );
              if ("failed" in report) return { failed: report.failed } as const;
              const real = yield* Effect.promise(() =>
                walks(module, model, report.tried!, { walks: 40, length: 6, seed: 1, externals }),
              );
              return { report, real } as const;
            });
          let judged = yield* judge();
          while (!("failed" in judged) && judged.real.sent === 0) {
            const asked = /Service not found: alchemy\/Domain\/ExternalSystem\/(\w+)/.exec(
              judged.real.failures[0] ?? "",
            )?.[1];
            const system = asked === undefined ? undefined : systems.get(asked);
            if (system === undefined || externals.includes(system)) break;
            externals.push(system);
            judged = yield* judge();
          }
          if ("failed" in judged) {
            out.push({ model: id, notRun: judged.failed, wrong: [], judged: 0, replayed: [] });
            continue;
          }
          const { report, real } = judged;
          if (real.sent === 0) {
            const why = real.failures[0] ?? "";
            const needs = /Service not found: ([\w/]+)/.exec(why)?.[1];
            out.push({
              model: id,
              notRun: needs
                ? `needs ${needs}`
                : why === ""
                  ? "nothing a caller sends"
                  : why.slice(0, 80),
              wrong: [],
              judged: 0,
              replayed: [],
            });
            continue;
          }
          // What it searched through to the end, with nothing left unrun, is all its values reach.
          const whole = report.complete && (report.unread ?? []).length === 0;
          const refuted = (report.refuted ?? []).map((text) => `${id}: ${text}`);
          const wrong = report.rules.flatMap((rule) => {
            const broke = real.broken.get(rule.name);
            if (broke && (rule.standing === "proved" || (rule.standing === "checked" && whole))) {
              return [
                `${id} ${rule.name}: the engine says ${rule.standing}, and a real run breaks it by ${broke.join(" ; ")}`,
              ];
            }
            if (rule.standing === "unreached" && whole && real.reached.has(rule.name)) {
              return [`${id} ${rule.name}: the engine says unreached, and a real run reaches it`];
            }
            return [];
          });
          // And what it says breaks a rule, or reaches something, the real model does too when
          // it is sent the same.
          const replayed: Array<string> = [];
          for (const rule of report.rules) {
            if (rule.standing !== "broken" && rule.standing !== "reached") continue;
            const wanted = rule.standing === "broken" ? "Broken" : "Reached";
            const sent = (apart: boolean) =>
              Effect.promise(() =>
                replay(
                  module,
                  model,
                  rule,
                  rule.trace ?? [],
                  Object.keys(report.tried!.contexts),
                  apart,
                ),
              );
            const whole = yield* sent(false);
            const ended =
              whole._tag === wanted || whole._tag === "NotSent" ? whole : yield* sent(true);
            replayed.push(
              `${id} ${rule.name}: ${ended._tag === wanted ? "confirmed" : ended._tag === "NotSent" ? `not replayed, ${ended.why}` : `the engine says ${rule.standing} and the real model ${ended._tag} by ${(rule.trace ?? []).map((step) => step.trim()).join(" ; ")}`}`,
            );
          }
          // A rule left checked says why, in words and as data: a kind of reason out of the
          // few a reader is told of, and something to do about it.
          const silent = report.rules
            .filter(
              (rule) =>
                rule.standing === "checked" &&
                (rule.unproved === undefined ||
                  rule.why === undefined ||
                  !REASONS.includes(rule.why.reason) ||
                  rule.why.fixes.length === 0),
            )
            .map((rule) => `${id} ${rule.name}`);
          // And one proved with rules nobody declared names each: a rule to paste, unless
          // it is one the solver found and could not be written out.
          unnamed.push(
            ...report.rules.flatMap((rule) =>
              (rule.inferred ?? []).flatMap((one) =>
                rule.standing === "proved" && (one.rule !== undefined || one.from === "solver")
                  ? []
                  : [`${id} ${rule.name}: ${one.name ?? one.from}`],
              ),
            ),
          );
          // Why a rule is not proved is its first line: what follows is an example the
          // solver picked, and another solver picks another.
          const first = (text: string) => text.split("\n")[0]!;
          const stands: Record<string, string | number | ReadonlyArray<string>> =
            Object.fromEntries(
              report.rules.map((rule) => [
                rule.name,
                rule.unproved !== undefined
                  ? `${rule.standing} (${rule.why?.reason}): ${first(rule.unproved)}`
                  : // What a proof leans on that nobody declared: a proof that comes to lean
                    // on something, or stops, is a change to see.
                    (rule.inferred ?? []).length > 0
                    ? `${rule.standing}${rule.given === undefined ? "" : `, given ${rule.given}`}, assuming ${rule
                        .inferred!.map((one) => one.name ?? "what the solver found")
                        .join(", ")}`
                    : rule.given === undefined
                      ? rule.standing
                      : `${rule.standing}, given ${rule.given}`,
              ]),
            );
          // A search cut short stops wherever its workers had got to: only one that ended is counted.
          // And one given numbers a solver named reaches what those numbers reach: another
          // solver, or another version of this one, names others.
          if (report.complete && (report.tried?.named ?? []).length === 0)
            stands["models reached"] = report.states;
          if ((report.unread ?? []).length > 0) stands["not run"] = [...report.unread!].sort();
          if ((report.left ?? []).length > 0) stands["left out"] = [...report.left!].sort();
          if ((report.assumed ?? []).length > 0)
            stands["taken for granted"] = report
              .assumed!.map((text) => first(text).split(", from ")[0]!)
              .sort();
          out.push({
            model: id,
            wrong: [...refuted, ...wrong],
            silent,
            stands,
            judged: real.judged.size,
            replayed,
          });
        }
      }
      expect(
        out.flatMap((one) => one.wrong),
        "the engine says one thing and a real run another",
      ).toEqual([]);
      expect(
        out.flatMap((one) => one.silent ?? []),
        "a rule is left checked and does not say why it is not proved, or what to do about it",
      ).toEqual([]);
      expect(unnamed, "a proof leans on a rule nobody declared, and does not give it").toEqual([]);
      expect(
        Object.fromEntries(out.flatMap((one) => (one.notRun ? [[one.model, one.notRun]] : []))),
      ).toEqual(notRun);
      // How every rule of every fixture stands is written down: a rule that was proved and is
      // now only checked is a proof lost, and nothing else here would say so.
      const stands = Object.fromEntries(
        out.flatMap((one) => (one.stands ? [[one.model, one.stands]] : [])),
      );
      if (process.env.UPDATE_STANDINGS === "1")
        fs.writeFileSync(standings, `${JSON.stringify(stands, null, 2)}\n`);
      expect(stands, "set UPDATE_STANDINGS=1 to write down how the rules now stand").toEqual(
        JSON.parse(fs.readFileSync(standings, "utf8")),
      );
      const replayed = out.flatMap((one) => one.replayed);
      expect(
        replayed
          .filter((one) => !one.endsWith(": confirmed") && !one.includes(": not replayed, "))
          .sort(),
        "the engine reports a sequence the real model does not follow",
      ).toEqual([...notConfirmed].sort());
      expect(replayed.filter((one) => one.endsWith(": confirmed")).length).toBeGreaterThan(40);
      // Most of them are run for real, and their rules called.
      expect(out.filter((one) => !one.notRun).length).toBeGreaterThan(50);
      expect(out.reduce((sum, one) => sum + one.judged, 0)).toBeGreaterThan(200);
    }).pipe(Effect.provide(NodeServices.layer)),
  // An engine built to count what it runs, as the coverage job builds it, is several times
  // slower than a release build.
  1_800_000,
);

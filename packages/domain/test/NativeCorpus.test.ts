import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { walks } from "./support/real.ts";

// Every model among the fixtures, checked by the engine and then run for real: in memory,
// many times over, sending the commands the engine says it sent. What the engine says of a
// rule is held against what the real runs find. A rule it proved, or checked through every
// model its values reach, is one no real run may break.

const dir = new URL("./fixtures/", import.meta.url);

/**
 * The models not run for real yet, and what each still needs. A model that leaves this list
 * is one the engine's answers are now held against real runs of.
 */
const notRun: Record<string, string> = {
  // A caller's command is refused without someone to send it as, and no caller is made.
  "Board.Board": "nothing a caller sends",
  "Club.Careless": "nothing a caller sends",
  "Club.Club": "nothing a caller sends",
  "Club.Vague": "nothing a caller sends",
  "Scale.Scale": "nothing a caller sends",
  // An external system has to be answered for: a real run has none to ask.
  "Booking.Booking": "needs alchemy/Domain/ExternalSystem/Numbers",
  "Booth.Booth": "needs alchemy/Domain/ExternalSystem/Numbers",
  "Shop.Shop": "needs alchemy/Domain/ExternalSystem/Risk",
  "Ticket.Tickets": "needs alchemy/Domain/ExternalSystem/Numbers",
  "Concierge.Concierge": "needs Concierge/Helper",
  // What compacts an aggregate is built with a Layer the fixture does not export.
  "Safe.Safe": "needs alchemy/Domain/Compaction/BringForward",
  "Strongroom.Strongroom": "needs alchemy/Domain/Compaction/BringForward",
  "LazyClub.LazyClub":
    "the engine does not read it: Member is declared with something that is no object",
  "Vault.Tampering":
    "Cause([Die(DefinitionError: DropDeposits changes events Slips is given, and Slip",
};

interface Judged {
  readonly model: string;
  readonly notRun?: string;
  readonly wrong: ReadonlyArray<string>;
  readonly judged: number;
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
          const report = yield* Native.check(model as never, {
            source,
            apis: apis as never,
            limit: 300_000,
          }).pipe(
            Effect.catchTag("NativeError", (error) =>
              Effect.succeed({ failed: `the engine does not read it: ${error.reason}` } as const),
            ),
          );
          if ("failed" in report) {
            out.push({ model: id, notRun: report.failed, wrong: [], judged: 0 });
            continue;
          }
          const real = yield* Effect.promise(() =>
            walks(module, model, report.tried!, { walks: 40, length: 6, seed: 1 }),
          );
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
            });
            continue;
          }
          // What it searched through to the end, with nothing left unrun, is all its values reach.
          const whole = report.complete && (report.unread ?? []).length === 0;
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
          out.push({ model: id, wrong, judged: real.judged.size });
        }
      }
      expect(
        out.flatMap((one) => one.wrong),
        "the engine says one thing and a real run another",
      ).toEqual([]);
      expect(
        Object.fromEntries(out.flatMap((one) => (one.notRun ? [[one.model, one.notRun]] : []))),
      ).toEqual(notRun);
      // Most of them are run for real, and their rules called.
      expect(out.filter((one) => !one.notRun).length).toBeGreaterThan(50);
      expect(out.reduce((sum, one) => sum + one.judged, 0)).toBeGreaterThan(200);
    }).pipe(Effect.provide(NodeServices.layer)),
  900_000,
);

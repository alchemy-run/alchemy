import { detectCapabilities } from "@alchemy.run/sigil/capabilities";
import * as Effect from "effect/Effect";
import type { TerminalCapabilities, TerminalOptions } from "../../Interaction.ts";
import { isNonInteractive } from "../../Util/interactive.ts";

/** Detect what the terminal behind the given streams supports. */
export const resolveCapabilities = Effect.fn(function* (
  options: TerminalOptions = {},
): Effect.fn.Return<TerminalCapabilities> {
  const stdout = options.stdout ?? process.stdout;
  const stdin = options.stdin ?? process.stdin;
  const detected = yield* Effect.sync(() => detectCapabilities({ stdout }));
  const input =
    options.input ?? (stdin.isTTY === true && stdout.isTTY === true && !(yield* isNonInteractive));
  return {
    input,
    columns: detected.size.columns,
    rows: detected.size.rows,
    colors: options.colors ?? detected.supports.color,
    unicode: options.unicode ?? detected.supports.unicode,
    alternateScreen: detected.supports.alternateScreen,
  };
});

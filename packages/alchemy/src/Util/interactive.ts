import * as Effect from "effect/Effect";
import { envFlag, optionalEnv } from "./Env.ts";

/**
 * Returns true when the current process looks like it's being driven by a
 * coding agent, CI runner, test runner, or anything else that won't render an
 * interactive TUI / prompt well.
 *
 * This is the process-level source of truth used by terminal capability
 * detection, auth configuration guards, and spawned-command stdin policy.
 *
 * Kept in `Util` (rather than `Cli`) so `Auth` can depend on it without
 * pulling in the CLI layer.
 */
// An explicit CLI flag beats every env-based heuristic. Checked via argv
// because capability detection runs while the CLI's service layers are
// built, before the command parser has produced flag values. Only scan up
// to a `--` separator so a positional argument that happens to be the
// literal text "--no-input" is not mistaken for the flag.
const hasNoInputFlag = (): boolean => {
  const separator = process.argv.indexOf("--");
  const flagArgs = separator === -1 ? process.argv : process.argv.slice(0, separator);
  return flagArgs.includes("--no-input");
};

// Known coding-agent env vars, ported from unjs/std-env (src/agents.ts).
// Best-effort — the isTTY checks at the call sites already catch most cases
// since agents typically pipe stdin/stdout. std-env's kiro check
// (TERM_PROGRAM=kiro gated on no-TTY) is deliberately omitted: both call
// sites only reach this function when stdin/stdout ARE a TTY, where that
// check would never match.
const AGENT_ENV = [
  // explicit override supported by std-env
  "AI_AGENT",
  // claude
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CLAUDE_CODE_ENTRYPOINT",
  // replit
  "REPL_ID",
  // gemini
  "GEMINI_CLI",
  // codex
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "CODEX_CLI",
  // opencode
  "OPENCODE",
  // auggie
  "AUGMENT_AGENT",
  // goose
  "GOOSE_PROVIDER",
  // junie
  "JUNIE_DATA",
  "JUNIE_SHIM_PATH",
  // aider
  "AIDER_MODEL",
  // cursor
  "CURSOR_AGENT",
] as const;

const isAgentEnv: Effect.Effect<boolean> = Effect.gen(function* () {
  for (const key of AGENT_ENV) {
    if (yield* envFlag(key)) return true;
  }
  // pi
  if (/\.pi[\\/]agent/.test((yield* optionalEnv("PATH")) ?? "")) return true;
  // devin
  return /devin/.test((yield* optionalEnv("EDITOR")) ?? "");
});

const isTty = Effect.sync(() => process.stdin.isTTY === true && process.stdout.isTTY === true);

export const isNonInteractive: Effect.Effect<boolean> = Effect.gen(function* () {
  if (yield* Effect.sync(hasNoInputFlag)) return true;
  if ((yield* optionalEnv("ALCHEMY_PLAIN")) === "1") return true;
  if ((yield* optionalEnv("ALCHEMY_NO_TUI")) === "1") return true;
  if ((yield* optionalEnv("ALCHEMY_TUI")) === "1") return false;
  if (!(yield* isTty)) return true;
  if (yield* envFlag("CI")) return true;
  return yield* isAgentEnv;
});

/**
 * Whether a plain line-based prompt can still read an answer from stdin.
 *
 * Distinct from {@link isNonInteractive}: `ALCHEMY_PLAIN` / `ALCHEMY_NO_TUI`
 * turn off the TUI *rendering*, not input — a human running plain mode in a
 * terminal can still answer a `[y/n]` question. Agents and CI pipe stdin
 * (or set their env markers) and land `false`.
 */
export const canPromptOnStdin: Effect.Effect<boolean> = Effect.gen(function* () {
  if (yield* Effect.sync(hasNoInputFlag)) return false;
  if (!(yield* isTty)) return false;
  if (yield* envFlag("CI")) return false;
  return !(yield* isAgentEnv);
});

export interface InteractionCapabilities {
  readonly input: boolean;
}

/** Process capabilities as an Effect so callers can replace them in tests. */
export const processInteractionCapabilities: Effect.Effect<InteractionCapabilities> = Effect.map(
  isNonInteractive,
  (nonInteractive) => ({ input: !nonInteractive }),
);

/** Select user-facing copy from an injected capability Effect. */
export const messageForCapabilities = <E, R>(
  capabilities: Effect.Effect<InteractionCapabilities, E, R>,
  interactive: string,
  nonInteractive: string,
): Effect.Effect<string, E, R> =>
  Effect.map(capabilities, ({ input }) => (input ? interactive : nonInteractive));

/** Prefer the profile dashboard when this process can own a TUI screen. */
export const profileCommandHint = (nonInteractiveCommand: string) =>
  messageForCapabilities(processInteractionCapabilities, "alchemy profile", nonInteractiveCommand);

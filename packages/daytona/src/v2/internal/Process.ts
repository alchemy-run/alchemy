import * as processes from "@distilled.cloud/daytona/v2/processes";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { inSandbox } from "./Toolbox.ts";

/** Default bounded wait timeout for `runCommand` when no timeout is specified (5 minutes). */
const DEFAULT_WAIT_TIMEOUT_MS = 300_000;
/** Per-poll cap on a single `waitProcess` HTTP long-poll (60 seconds) to avoid proxy timeouts. */
const WAIT_POLL_CHUNK_MS = 60_000;

/**
 * A process ran past its `timeout` (`exec`, `start`'s `wait`) and was killed
 * with `SIGKILL`. Catch it with `Effect.catchTag("DaytonaV2.ProcessTimedOut", …)`.
 */
export class ProcessTimedOut extends Data.TaggedError("DaytonaV2.ProcessTimedOut")<{
  /** The Daytona process ID. */
  readonly processId: string;
  /** The daemon's reason, `"timed_out"`. */
  readonly reason: string;
}> {
  override get message() {
    return `Process ${this.processId} timed out (${this.reason}).`;
  }
}

/**
 * A process ended without an exit code: killed by a signal (reason
 * `"signaled"`, as after `kill()`), lost (`"lost"`), or failed to start
 * (`"failed"`). `exec` and `start`'s `wait` fail
 * with it. Catch it with `Effect.catchTag("DaytonaV2.ProcessTerminated", …)`.
 */
export class ProcessTerminated extends Data.TaggedError("DaytonaV2.ProcessTerminated")<{
  /** The Daytona process ID. */
  readonly processId: string;
  /** The daemon's reason: `"signaled"`, `"lost"`, `"failed"`, or `"unknown"` without one. */
  readonly reason: string;
  /** The signal that ended it, such as `"SIGKILL"`, when signaled. */
  readonly signal?: string;
}> {
  override get message() {
    return `Process ${this.processId} terminated (${this.reason}${this.signal ? `, signal ${this.signal}` : ""}).`;
  }
}

/** Resolve a terminal process outcome to an exit code, failing on timeout or abnormal termination. */
export const resolveExitCode = (
  processId: string,
  result: {
    readonly exitCode?: number | null | undefined;
    readonly reason?: processes.Reason | null | undefined;
    readonly signal?: string | null | undefined;
  },
): Effect.Effect<number, ProcessTimedOut | ProcessTerminated> => {
  if (result.reason === "timed_out") {
    return Effect.fail(new ProcessTimedOut({ processId, reason: result.reason }));
  }
  if (result.reason != null && result.reason !== "exited") {
    return Effect.fail(
      new ProcessTerminated({
        processId,
        reason: result.reason,
        signal: result.signal ?? undefined,
      }),
    );
  }
  if (result.exitCode == null) {
    return Effect.fail(
      new ProcessTerminated({
        processId,
        reason: result.reason ?? "unknown",
        signal: result.signal ?? undefined,
      }),
    );
  }
  return Effect.succeed(result.exitCode);
};

export interface RunCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
}

/** Collect all log pages of a process after it reaches terminal state. */
export const collectProcessLogs = Effect.fn(function* (
  processId: string,
  initial?: processes.ProcessLogsResponse | null,
) {
  let stdout = "";
  let stderr = "";
  let output = "";
  const append = (frames: ReadonlyArray<processes.LogFrameDto>) => {
    for (const frame of frames) {
      output += frame.data;
      if (frame.channel === "stderr") stderr += frame.data;
      else stdout += frame.data;
    }
  };
  let page = initial ?? undefined;
  let cursor: string | undefined;
  if (page !== undefined) {
    append(page.frames);
    if (page.eof) return { stdout, stderr, output };
    cursor = page.nextCursor;
  }
  // Bounded pagination loop so a misbehaving daemon cannot loop forever.
  for (let i = 0; i < 1000; i++) {
    const next = yield* processes.getProcessLogs({
      id: processId,
      cursor,
      encoding: "text",
    });
    append(next.frames);
    if (next.eof || next.nextCursor === cursor) break;
    cursor = next.nextCursor;
  }
  return { stdout, stderr, output };
});

/**
 * Wait for a process to reach terminal state by polling `waitProcess` in
 * bounded <=60s chunks so intermediate proxies never sever a single long-lived
 * HTTP request. When `timeoutMs` is positive and the overall deadline expires,
 * sends `SIGKILL` and returns `{ reason: "timed_out" }`.
 */
export const waitProcessChunked = Effect.fn(function* (
  processId: string,
  options?: { readonly timeoutMs?: number | undefined },
) {
  const timeoutMs = options?.timeoutMs;
  const hasDeadline = timeoutMs !== undefined && timeoutMs > 0;
  const startedAt = yield* Clock.currentTimeMillis;
  const deadline = hasDeadline ? startedAt + timeoutMs : undefined;
  const maxPolls = hasDeadline ? Math.max(1, Math.ceil(timeoutMs / WAIT_POLL_CHUNK_MS) + 2) : 1440;
  let outcome: processes.ExitResult = { reason: "timed_out" };
  for (let i = 0; i < maxPolls; i++) {
    let chunkMs = WAIT_POLL_CHUNK_MS;
    if (deadline !== undefined) {
      const now = yield* Clock.currentTimeMillis;
      const remaining = deadline - now;
      if (remaining <= 0) break;
      chunkMs = Math.min(remaining, WAIT_POLL_CHUNK_MS);
    }
    const waited = yield* processes.waitProcess({ id: processId, timeoutMs: chunkMs });
    if (waited.reason !== "timed_out") {
      outcome = waited;
      break;
    }
    if (deadline !== undefined && (yield* Clock.currentTimeMillis) >= deadline) {
      outcome = waited;
      break;
    }
    const status = yield* processes.getProcess({ id: processId });
    if (status.state === "terminal") {
      outcome = status;
      break;
    }
  }
  if (hasDeadline && outcome.reason === "timed_out") {
    yield* processes.signalProcess({ id: processId, signal: "SIGKILL" }).pipe(Effect.ignore);
  }
  return outcome;
});

/**
 * Run a shell command or argv inside a Daytona v2 sandbox and wait until it
 * exits, collecting stdout, stderr, and combined output.
 */
export const runCommand = Effect.fn(function* (
  sandboxId: string,
  toolboxProxyUrl: string | null | undefined,
  options: {
    readonly command: string | ReadonlyArray<string>;
    readonly cwd?: string;
    readonly env?: Record<string, string>;
    readonly timeoutMs?: number;
    readonly sandboxToken?: Redacted.Redacted<string>;
  },
) {
  const effectiveTimeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const scope = inSandbox(sandboxId, toolboxProxyUrl, options.sandboxToken);
  const created = yield* processes
    .createProcess({
      kind: "exec",
      ...(typeof options.command === "string"
        ? { shellCommand: options.command }
        : { argv: [...options.command] }),
      cwd: options.cwd,
      env: options.env,
      timeoutMs: effectiveTimeoutMs,
      waitMs: Math.min(effectiveTimeoutMs, 30_000),
      logs: "text",
      keepLogs: "on_exit_ttl",
    })
    .pipe(scope);

  const terminal: {
    readonly exitCode?: number | null | undefined;
    readonly reason?: processes.Reason | null | undefined;
    readonly signal?: string | null | undefined;
  } =
    created.state === "terminal"
      ? created
      : yield* waitProcessChunked(created.id, { timeoutMs: effectiveTimeoutMs }).pipe(scope);
  const exitCode = yield* resolveExitCode(created.id, terminal);
  const logs = yield* collectProcessLogs(created.id, created.logs).pipe(scope);
  return {
    exitCode,
    stdout: logs.stdout,
    stderr: logs.stderr,
    output: logs.output,
  } satisfies RunCommandResult;
});

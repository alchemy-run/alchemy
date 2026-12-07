import * as DaytonaV2 from "@alchemy.run/daytona/v2";

/**
 * The sandbox the computer-use host drives through `ConnectSandbox`. It has
 * no `desktop` (that create-time setting is a per-organization feature):
 * computer use starts an XFCE desktop at 1280x720 on demand, which needs
 * 2048 MiB. Its timeout outlasts the suite so it isn't deleted mid-run.
 */
export const CuTarget = DaytonaV2.Sandbox("CuTarget", {
  cpu: 1,
  memoryMib: 2048,
  lifecyclePolicy: { timeout: "1 hour" },
});

/** The title of the terminal window the keyboard scenario types into. */
export const TERMINAL_TITLE = "alchemy-cu-term";

/** The file the typed command writes inside `CuTarget`. */
export const TYPED_FILE = "/tmp/alchemy-cu-typed.txt";

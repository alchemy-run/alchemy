import * as DaytonaV2 from "@alchemy.run/daytona/v2";

/** The `git` module shells out to `git`, which the full Debian image ships (the slim one doesn't). */
export const GitImage = DaytonaV2.Image("FilesGit", { image: "node:22-bookworm" });

/** The sandbox the files host reaches through `ConnectSandbox`. */
export const FilesTarget = DaytonaV2.Sandbox("FilesTarget", { image: GitImage });

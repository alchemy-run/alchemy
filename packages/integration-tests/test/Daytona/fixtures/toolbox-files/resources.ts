import * as Daytona from "@alchemy.run/daytona";

/** The `git` module shells out to `git`, which the full Debian image ships (the slim one doesn't). */
export const GitImage = Daytona.Image("FilesGit", { image: "node:22-bookworm" });

/** The sandbox the files host reaches through `ConnectSandbox`. */
export const FilesTarget = Daytona.Sandbox("FilesTarget", { image: GitImage });

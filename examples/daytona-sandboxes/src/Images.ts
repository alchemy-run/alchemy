// src/Images.ts
import * as Daytona from "@alchemy.run/daytona";

/** Node 24 with git. */
export const Base = Daytona.Image("Base", { image: "node:24-bookworm" });

/** The image every sandbox boots from: Base with the repository cloned, captured at deploy. */
export const Warm = Daytona.Image("Warm", {
  from: Base,
  run: ["git clone --depth 1 https://github.com/sindresorhus/is /home/daytona/repo"],
});

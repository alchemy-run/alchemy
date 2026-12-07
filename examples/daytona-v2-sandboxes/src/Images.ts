// src/Images.ts
import * as DaytonaV2 from "@alchemy.run/daytona/v2";

/** Node 24 with git. */
export const Base = DaytonaV2.Image("Base", { image: "node:24-bookworm" });

/** The image every sandbox boots from: Base with the repository cloned, captured at deploy. */
export const Warm = DaytonaV2.Image("Warm", {
  from: Base,
  run: ["git clone --depth 1 https://github.com/sindresorhus/is /home/daytona/repo"],
});

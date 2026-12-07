// src/Images.ts
import * as DaytonaV2 from "@alchemy.run/daytona/v2";

/** The runner program runs with `node`; Daytona's default image has none. */
export const Node = DaytonaV2.Image("Node", { image: "node:22-bookworm-slim" });

/** Each job sandbox boots from Python. */
export const Python = DaytonaV2.Image("Python", { image: "python:3.12-slim" });

// src/Images.ts
import * as Daytona from "@alchemy.run/daytona";

/** The runner program runs with `node`; Daytona's default image has none. */
export const Node = Daytona.Image("Node", { image: "node:22-bookworm-slim" });

/** Each job sandbox boots from Python. */
export const Python = Daytona.Image("Python", { image: "python:3.12-slim" });

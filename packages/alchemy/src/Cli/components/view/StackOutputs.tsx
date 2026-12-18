/** @jsxRuntime automatic */
/** @jsxImportSource @alchemy.run/sigil */
import { inspect } from "node:util";
import { AnsiText } from "@alchemy.run/sigil";
import type { ReactNode } from "react";
import { Box, useCliEnvironment } from "../ui/index.ts";

// Print stack outputs in full: no nesting, array or string limits.
const full = { depth: null, maxArrayLength: null, maxStringLength: null } as const;

export interface StackOutputsProps {
  readonly value: unknown;
  readonly offset?: number;
  readonly limit?: number;
}

export function StackOutputs({
  value,
  offset = 0,
  limit = Number.POSITIVE_INFINITY,
}: StackOutputsProps) {
  const { colors } = useCliEnvironment();
  const output = inspect(value, { ...full, colors });
  const lines = output.split("\n").slice(offset, offset + limit);

  return (
    <Box flexDirection="column">
      {lines.map((line, index) => (
        <AnsiText key={offset + index} wrap="none">
          {line || " "}
        </AnsiText>
      ))}
    </Box>
  );
}

export const stackOutputLineCount = (value: unknown): number =>
  inspect(value, { ...full, colors: false }).split("\n").length;

export const stackOutputsView = (value: unknown): ReactNode => <StackOutputs value={value} />;

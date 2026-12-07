import type { Attribute } from "@distilled.cloud/depot/ci-secrets";
import { deepEqual } from "alchemy/Diff";

const selectors = (attributes: readonly Attribute[] = []) =>
  attributes.map(({ key, value }) => JSON.stringify([key, value])).sort();

export const sameSelectors = (left?: readonly Attribute[], right?: readonly Attribute[]) =>
  deepEqual(selectors(left), selectors(right));

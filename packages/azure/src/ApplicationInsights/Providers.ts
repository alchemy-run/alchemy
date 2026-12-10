import * as Layer from "effect/Layer";
import { Component, ComponentProvider } from "./Component.ts";
import { Workbook, WorkbookProvider } from "./Workbook.ts";

export const resources = [Component, Workbook];
export const layers = () => Layer.mergeAll(ComponentProvider(), WorkbookProvider());

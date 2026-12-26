import * as Layer from "effect/Layer";
import { RecordList, RecordListProvider } from "./RecordList.ts";
import { RecordSet, RecordSetProvider } from "./RecordSet.ts";
import { Zone, ZoneProvider } from "./Zone.ts";

export const resources = [RecordList, RecordSet, Zone];
export const layers = () =>
  Layer.mergeAll(RecordListProvider(), RecordSetProvider(), ZoneProvider());

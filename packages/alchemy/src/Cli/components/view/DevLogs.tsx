/** @jsxRuntime automatic */
/** @jsxImportSource @alchemy.run/sigil */
import { AnsiText } from "@alchemy.run/sigil";
import { useState, useSyncExternalStore } from "@alchemy.run/sigil/react";
import {
  Box,
  KeyBar,
  Text,
  TextField,
  useKeyGlyphs,
  useTerminalInput,
  useTerminalSize,
} from "../ui/index.ts";
import { Plan, type PlanTree } from "./PlanView.tsx";

interface Line {
  readonly id: number;
  readonly resource: string;
  readonly text: string;
}

// Keep recent terminal lines even before the viewer opens. Only divert them
// from scrollback while a viewer is mounted. The run log is a separate sink.
export class DevLogHistory {
  private readonly lines: Line[] = [];
  private sequence = 0;
  private readonly listeners = new Set<() => void>();

  append = (fqn: string, text: string) => {
    const resource = fqn.toLowerCase();
    for (const line of text.split(/\r?\n/)) {
      this.lines.push({ id: ++this.sequence, resource, text: line });
    }
    if (this.lines.length > 2000) this.lines.splice(0, this.lines.length - 2000);
    for (const notify of this.listeners) notify();
    return this.listeners.size > 0;
  };

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };

  snapshot = () => this.sequence;

  matching(query: string) {
    const needle = query.trim().toLowerCase();
    return this.lines.filter((line) => line.resource.includes(needle));
  }
}

export function DevPlan({ tree, history }: { tree: PlanTree; history: DevLogHistory }) {
  const [open, setOpen] = useState(false);
  useTerminalInput(
    (input, key) => {
      if (!key.ctrl && !key.meta && input === "/") setOpen(true);
    },
    { active: !open },
  );
  return open ? (
    <LogViewer history={history} close={() => setOpen(false)} />
  ) : (
    <Plan tree={tree} collapsible />
  );
}

function LogViewer({ history, close }: { history: DevLogHistory; close: () => void }) {
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<string | undefined>("");
  const [anchor, setAnchor] = useState<number>();
  const { rows } = useTerminalSize();
  const keys = useKeyGlyphs();
  useSyncExternalStore(history.subscribe, history.snapshot);
  const lines = history.matching(draft ?? query);
  const height = Math.max(1, rows - 5);
  const tail = Math.max(0, lines.length - height);
  // Anchor to a line, not a distance from the tail, as the buffer rolls over.
  const start =
    anchor === undefined
      ? tail
      : Math.min(
          tail,
          Math.max(
            0,
            lines.findIndex((line) => line.id >= anchor),
          ),
        );
  const move = (offset: number) =>
    setAnchor(offset >= tail ? undefined : lines[Math.max(0, offset)]?.id);
  useTerminalInput((input, key) => {
    if (key.up) move(start - 1);
    else if (key.down) move(start + 1);
    else if (key.pageUp) move(start - height);
    else if (key.pageDown) move(start + height);
    else if (draft !== undefined) return;
    else if (key.home) move(0);
    else if (key.end) move(tail);
    else if (key.escape) close();
    else if (input === "/" && !key.ctrl && !key.meta) setDraft(query);
  });
  return (
    <Box flexDirection="column">
      <Text tone="muted" wrap="truncate-end">
        Resource logs · {lines.length} matching ·{" "}
        {start === tail ? "live" : `${tail - start} below`}
      </Text>
      {lines.length === 0 ? <Text tone="muted">No matching logs</Text> : null}
      {lines.slice(start, start + height).map((line) => (
        <AnsiText key={line.id} wrap="truncate-end">
          {line.text || " "}
        </AnsiText>
      ))}
      {draft === undefined ? (
        <Text wrap="truncate-end">/ {query || "all resources"}</Text>
      ) : (
        <Box gap={1}>
          <Text>/</Text>
          <TextField
            value={draft}
            placeholder="filter by resource"
            active
            onChange={(value) => {
              setDraft(value);
              setAnchor(undefined);
            }}
            onSubmit={(value) => {
              setQuery(value);
              setDraft(undefined);
            }}
            onCancel={() => (query === "" ? close() : setDraft(undefined))}
          />
        </Box>
      )}
      <KeyBar
        marginTop={0}
        keys={
          draft === undefined
            ? [
                [keys.upDown, "scroll"],
                ["End", "follow"],
                ["/", "filter"],
                ["Esc", "close"],
              ]
            : [
                [keys.upDown, "scroll"],
                ["Enter", "apply"],
                ["Esc", "cancel"],
              ]
        }
      />
    </Box>
  );
}

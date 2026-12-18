/** @jsxRuntime automatic */
/** @jsxImportSource @alchemy.run/sigil */
import { AnsiText } from "@alchemy.run/sigil";
import { useLayoutEffect, useState, useSyncExternalStore } from "@alchemy.run/sigil/react";
import * as LogLevel from "effect/LogLevel";
import {
  Box,
  KeyBar,
  Text,
  TextField,
  useKeyGlyphs,
  useTerminalInput,
  useTerminalSize,
} from "../ui/index.ts";

interface Line {
  readonly id: number;
  readonly resource: string;
  readonly text: string;
  readonly level: LogLevel.Severity;
}

// A filter only changes the projection. Every resource line still enters the
// same bounded history, and the run log remains a separate sink.
export class DevLogHistory {
  private readonly lines: Line[] = [];
  private sequence = 0;
  private readonly listeners = new Set<() => void>();

  // The terminal owns rows above the live window. Keep a high-water mark
  // so widening the window or clearing a filter never prints them twice.
  private printed = 0;
  private write: ((text: string) => void) | undefined;
  private view: { matches: (line: Line) => boolean; pending: Line[]; height: number } | undefined;

  follow(query: string, minimum: LogLevel.LogLevel, height: number) {
    const matches = logFilter(query, minimum);
    const pending = this.lines.filter((line) => line.id > this.printed && matches(line));
    this.view = { matches, pending, height };
    this.flush();
    return () => {
      this.view = undefined;
    };
  }

  private flush() {
    if (!this.view || !this.write) return;
    const { pending, height } = this.view;
    if (pending.length <= height) return;
    const outgoing = pending.splice(0, pending.length - height);
    this.printed = outgoing[outgoing.length - 1]!.id;
    this.write(outgoing.map((line) => line.text).join("\n"));
  }

  append = (fqn: string, level: LogLevel.Severity, text: string, write: (text: string) => void) => {
    const resource = fqn.toLowerCase();
    for (const line of text.split(/\r?\n/)) {
      const entry = { id: ++this.sequence, resource, level, text: line };
      this.lines.push(entry);
      if (this.view?.matches(entry)) this.view.pending.push(entry);
    }
    this.write = write;
    // Flush before eviction, even when one burst exceeds the entire buffer.
    this.flush();
    if (this.lines.length > 2000) {
      this.lines.splice(0, this.lines.length - 2000);
      const pending = this.view?.pending;
      while (pending?.[0] && pending[0].id <= this.sequence - 2000) pending.shift();
    }
    for (const notify of this.listeners) notify();
    return true;
  };

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };

  snapshot = () => this.sequence;

  matching(query: string, minimum: LogLevel.LogLevel) {
    if (!query && minimum === "All") return this.lines;
    return this.lines.filter(logFilter(query, minimum));
  }
}

function logFilter(query: string, minimum: LogLevel.LogLevel) {
  const needle = query.trim().toLowerCase();
  return (line: Line) =>
    LogLevel.isGreaterThanOrEqualTo(line.level, minimum) && line.resource.includes(needle);
}

const levels = ["All", "Debug", "Info", "Warn", "Error", "Fatal"] as const;

export function LogViewer({
  history,
  expanded,
  editing,
  setEditing,
}: {
  history: DevLogHistory;
  expanded: boolean;
  editing: boolean;
  setEditing: (editing: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [level, setLevel] = useState(0);
  const minimum = levels[level] ?? "All";
  const [anchor, setAnchor] = useState<number>();
  const { rows } = useTerminalSize();
  const keys = useKeyGlyphs();
  useSyncExternalStore(history.subscribe, history.snapshot);
  const resource = editing ? draft : query;
  const lines = history.matching(resource, minimum);
  const height = Math.max(1, expanded ? Math.floor((rows - 8) / 2) : rows - 5);
  useLayoutEffect(
    () => (anchor === undefined ? history.follow(resource, minimum, height) : undefined),
    [history, resource, minimum, height, anchor],
  );
  const tail = Math.max(0, lines.length - height);
  // Anchor to a line, not a distance from the tail, as the buffer rolls over.
  const anchored = anchor === undefined ? tail : lines.findIndex((line) => line.id >= anchor);
  const start = Math.max(0, Math.min(tail, anchored));
  const move = (offset: number) =>
    setAnchor(offset >= tail ? undefined : lines[Math.max(0, offset)]?.id);
  useTerminalInput((input, key) => {
    if (editing || key.ctrl || key.meta) return;
    if (input === "/") {
      setDraft(query);
      setEditing(true);
    } else if (input.toLowerCase() === "l") {
      setLevel((current) => (current + 1) % levels.length);
      setAnchor(undefined);
    } else if (key.escape) {
      setQuery("");
      setLevel(0);
      setAnchor(undefined);
    } else if (!expanded) {
      if (key.up) move(start - 1);
      else if (key.down) move(start + 1);
      else if (key.pageUp) move(start - height);
      else if (key.pageDown) move(start + height);
      else if (key.home) move(0);
      else if (key.end) move(tail);
    }
  });
  return (
    <Box flexDirection="column">
      <Box flexDirection="column" height={height} justifyContent="flex-end">
        {lines.length === 0 && (resource || level > 0) ? (
          <Text tone="muted">No matching logs</Text>
        ) : null}
        {lines.slice(start, start + height).map((line) => (
          <AnsiText key={line.id} wrap="truncate-end">
            {line.text || " "}
          </AnsiText>
        ))}
      </Box>
      <Text tone="muted" wrap="truncate-end">
        {minimum === "All" ? "All levels" : `${minimum}+`} · {lines.length} matching ·{" "}
        {start === tail ? "live" : `${tail - start} below`}
        {query && !editing ? ` · / ${query}` : ""}
      </Text>
      {editing ? (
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
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
          <Text tone="muted">Enter apply · Esc cancel</Text>
        </Box>
      ) : (
        <KeyBar
          marginTop={0}
          keys={[
            ["/", "resource"],
            ["l", "level"],
            ...(query || level ? [["Esc", "clear"] as const] : []),
            ...(!expanded
              ? [[keys.upDown, "scroll logs"] as const, ["End", "follow"] as const]
              : []),
          ]}
        />
      )}
    </Box>
  );
}

import { AnsiText, getCapabilities, useStdin, useStdout } from "@alchemy.run/sigil";
import {
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "@alchemy.run/sigil/react";
/** @jsxRuntime automatic */
/** @jsxImportSource @alchemy.run/sigil */
import { TerminalInput } from "@alchemy.run/sigil/terminal";
import * as LogLevel from "effect/LogLevel";
import {
  Box,
  KeyBar,
  Text,
  TextField,
  useCliEnvironment,
  useKeyGlyphs,
  useTerminalInput,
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

  append = (fqn: string, level: LogLevel.Severity, text: string) => {
    const resource = fqn.toLowerCase();
    for (const line of text.split(/\r?\n/)) {
      this.lines.push({ id: ++this.sequence, resource, level, text: line });
    }
    if (this.lines.length > 2000) this.lines.splice(0, this.lines.length - 2000);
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
    const needle = query.trim().toLowerCase();
    return this.lines.filter(
      (line) =>
        LogLevel.isGreaterThanOrEqualTo(line.level, minimum) && line.resource.includes(needle),
    );
  }
}

// Sigil consumes mouse reports before useInput runs. Observe the same bytes
// without reading from stdin, using its decoder for split reports and paste.
function useLogWheel(scroll: (delta: number) => void) {
  const { stdin } = useStdin();
  const { stdout } = useStdout();
  const { alternateScreen } = useCliEnvironment();
  const onScroll = useEffectEvent(scroll);
  useLayoutEffect(() => {
    if (!alternateScreen) return;
    const input = new TerminalInput(getCapabilities(stdin, stdout));
    const unsubscribe = input.subscribeMouse((event) => {
      if (event.type === "wheel") onScroll(event.button === "wheel-up" ? -1 : 1);
    });
    const observe = (chunk: string | Buffer) => input.push(chunk.toString());
    stdin.on("data", observe);
    stdout.write("\x1b[?1000h\x1b[?1006h");
    return () => {
      stdout.write("\x1b[?1006l\x1b[?1000l");
      stdin.off("data", observe);
      unsubscribe();
    };
  }, [stdin, stdout, alternateScreen]);
}

const levels = ["All", "Debug", "Info", "Warn", "Error", "Fatal"] as const;

export function LogViewer({
  height,
  history,
  expanded,
  editing,
  setEditing,
}: {
  height: number;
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
  const keys = useKeyGlyphs();
  useSyncExternalStore(history.subscribe, history.snapshot);
  const resource = editing ? draft : query;
  const lines = history.matching(resource, minimum);
  const tail = Math.max(0, lines.length - height);
  // Anchor to a line, not a distance from the tail, as the buffer rolls over.
  const position = (id: number | undefined) =>
    id === undefined
      ? tail
      : Math.max(
          0,
          Math.min(
            tail,
            lines.findIndex((line) => line.id >= id),
          ),
        );
  const start = position(anchor);
  const anchorAt = (offset: number) =>
    offset >= tail ? undefined : lines[Math.max(0, offset)]?.id;
  const move = (offset: number) => setAnchor(anchorAt(offset));
  useLayoutEffect(() => {
    if (anchor !== undefined && start === tail) setAnchor(undefined);
  }, [anchor, start, tail]);
  // Multiple trackpad ticks can arrive before React commits a frame.
  useLogWheel((delta) => setAnchor((current) => anchorAt(position(current) + delta)));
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

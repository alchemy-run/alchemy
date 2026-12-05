// The places of a stage diagram's boxes, frames and lines, from dagre, left to right, and then with
// the boxes that the user moved or resized.
import { Graph, layout, type EdgeLabel, type GraphLabel, type NodeLabel } from "@dagrejs/dagre";
import type { DiagramBoxPayload, StagePayload } from "../src/internal/Schema.ts";
import type { BoxChange } from "../src/internal/UiStateSchema.ts";

type Diagram = StagePayload["diagram"];

const BOX_WIDTH = 280;

/** The own rows of a box, then the rows that belong to it. */
export const boxResources = ({ resources }: StagePayload, box: DiagramBoxPayload) => {
  const byFqn = new Map(resources.map((resource) => [resource.fqn, resource]));
  return [...box.rows, ...box.folded]
    .map((fqn) => byFqn.get(fqn))
    .filter((resource) => resource !== undefined);
};

/** The type name of a box with what follows it, such as `Convex Deployment, production`. */
export const boxTypeText = ({ typeName, qualifier }: DiagramBoxPayload) =>
  qualifier === null ? typeName : `${typeName}, ${qualifier}`;

/** The schedules of a box on one line: the first as it is, each later one from a lower case letter. */
export const schedulesText = (schedules: ReadonlyArray<string>) =>
  schedules
    .map((schedule, index) =>
      index === 0 ? schedule : `${schedule.charAt(0).toLowerCase()}${schedule.slice(1)}`,
    )
    .join(", ");

/** A piece of a text in one font: the code font, or the font of the page. */
type Run = { text: string; code: boolean };

const code = (text: string): Run => ({ text, code: true });
const plain = (text: string): Run => ({ text, code: false });

/**
 * A line of a box as runs, without a status, which comes and goes during a deploy: the label, then
 * each item's name in the code font and its note.
 */
const partRuns = ({ label, items }: DiagramBoxPayload["parts"][number]) => [
  plain(label),
  ...items.flatMap(({ name, note }, index) => {
    const comma = index < items.length - 1 ? "," : "";
    return note === null
      ? [code(`${name ?? ""}${comma}`)]
      : [...(name === null ? [] : [code(name)]), plain(`${note}${comma}`)];
  }),
];

/**
 * The lines that `runs` take in `width` pixels, at most `max`, when the text breaks at spaces and
 * inside a word longer than a line. A character is 0.62 of `fontSize` in the code font and 0.56 in
 * the font of the page, a little wider than the fonts are, so a text never takes more lines than it
 * gets.
 */
const linesOf = (runs: ReadonlyArray<Run>, width: number, fontSize: number, max = Infinity) => {
  let lines = 1;
  let used = 0;
  for (const run of runs) {
    const character = fontSize * (run.code ? 0.62 : 0.56);
    const perLine = Math.max(1, Math.floor(width / character));
    for (const word of run.text.split(" ").filter((text) => text !== "")) {
      const space = used === 0 ? 0 : character;
      if (used + space + word.length * character <= width) {
        used += space + word.length * character;
      } else {
        const whole = Math.ceil(word.length / perLine);
        lines += (used === 0 ? 0 : 1) + whole - 1;
        used = (word.length - (whole - 1) * perLine) * character;
      }
    }
  }
  return Math.min(max, lines);
};

/** The box without its border and padding, and the space beside the icon and beside the clock. */
const INNER_WIDTH = BOX_WIDTH - 22;
const TEXT_WIDTH = INNER_WIDTH - 54;
const SCHEDULE_WIDTH = INNER_WIDTH - 18;

/**
 * The lines that each text of a box gets. The layout needs the height of a box before the browser
 * draws it, so the box shows its name and type with these lines and cuts the rest. A status is no
 * part of it, so that an answer that changes only statuses keeps every box in place.
 */
export const boxLines = (box: DiagramBoxPayload) => ({
  name: linesOf([code(box.name)], TEXT_WIDTH, 13, 3),
  typeName: linesOf([plain(boxTypeText(box))], TEXT_WIDTH, 12, 2),
  addresses: box.addresses.map(({ text }) => linesOf([code(text)], INNER_WIDTH, 12)),
  schedules:
    box.schedules.length === 0
      ? 0
      : linesOf([plain(schedulesText(box.schedules))], SCHEDULE_WIDTH, 12),
  providerNames: box.providerNames.map((name) => linesOf([code(name)], INNER_WIDTH, 12)),
  parts: box.parts.map((part) => linesOf(partRuns(part), INNER_WIDTH, 12)),
});

/** A line of 12 px text, and the space above each group of lines below the icon row, in pixels. */
const LINE = 18;
const GROUP_GAP = 6;

/** Border and padding, the icon row, then each group of lines that the box has. */
const boxHeight = (box: DiagramBoxPayload) => {
  const { name, typeName, addresses, schedules, providerNames, parts } = boxLines(box);
  return (
    22 +
    Math.max(50, Math.ceil(name * 16.9 + typeName * 16)) +
    [addresses, [schedules], providerNames, parts]
      .map((group) => group.reduce((sum, count) => sum + count, 0))
      .reduce((sum, count) => sum + (count === 0 ? 0 : GROUP_GAP + count * LINE), 0)
  );
};

const FRAME_PADDING = 12;
const FRAME_TITLE = 24;

export type Point = { x: number; y: number };

/** The most space between two lines at one side of a box, and the space they leave at its corners. */
const LINE_GAP = 24;
const CORNER = 8;

/**
 * A line between a box with a URL and a box without one starts at the box with the URL, so boxes
 * with a URL come first. The arrow of a line points at the box that the other box uses. A namespace
 * is a dagre cluster, drawn as a frame around its boxes.
 */
export function layoutDiagram({ boxes, lines: diagramLines }: Diagram) {
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>({ compound: true });
  const longest = Math.max(0, ...diagramLines.flatMap((line) => line.labels.map((l) => l.length)));
  // A label is 11px monospace text, about 6.7px for each character.
  graph.setGraph({ rankdir: "LR", nodesep: 32, ranksep: Math.max(72, longest * 6.7 + 48) });
  const byId = new Map(boxes.map((box) => [box.id, box]));
  // dagre fails on a node with the name of a method of `Object`, such as `constructor`.
  const nodeOf = (id: string) => `box:${id}`;
  for (const box of boxes) {
    graph.setNode(nodeOf(box.id), { width: BOX_WIDTH, height: boxHeight(box) });
    if (box.namespace.length > 0) {
      const frame = `namespace:${box.namespace.join("/")}`;
      graph.setNode(frame, { width: 0, height: 0 });
      graph.setParent(nodeOf(box.id), frame);
    }
  }
  const hasUrl = (id: string) => (byId.get(id)?.urls.length ?? 0) > 0;
  const edges = diagramLines.map(({ from, to, labels }, index) => {
    const reversed = hasUrl(to) && !hasUrl(from);
    const [source, target] = reversed ? [to, from] : [from, to];
    graph.setEdge(nodeOf(source), nodeOf(target), {});
    return {
      id: `line-${index}`,
      source,
      target,
      arrow: reversed ? ("start" as const) : ("end" as const),
      labels,
    };
  });
  // dagre puts every box without lines in its first column, so such a box without a URL gets a
  // hidden line from a box with a URL, of its own namespace when one has a URL.
  const linked = new Set(edges.flatMap((line) => [line.source, line.target]));
  const entries = boxes.filter((box) => box.urls.length > 0);
  for (const box of boxes.filter((box) => !linked.has(box.id) && box.urls.length === 0)) {
    const entry =
      entries.find((other) => other.namespace.join("/") === box.namespace.join("/")) ??
      entries.at(0);
    if (entry) {
      graph.setEdge(nodeOf(entry.id), nodeOf(box.id), {});
    }
  }
  layout(graph);

  // dagre sets `x` and `y`, the centre, of every node in `layout`.
  const placed = boxes.map((box) => {
    const { x = 0, y = 0, width, height } = graph.node(nodeOf(box.id));
    return { box, x: x - width / 2, y: y - height / 2, width, height, sized: false };
  });
  const { x, y } = boundsOf([...placed, ...framesOf(placed)]);
  // dagre puts one box of a loop to the right of the box it uses: that line runs back, to the left.
  const left = new Map(placed.map((node) => [node.box.id, node.x]));
  const lines = edges.map((line) => ({
    ...line,
    back: (left.get(line.source) ?? 0) > (left.get(line.target) ?? 0),
  }));
  return drawn(
    placed.map((node) => ({ ...node, x: node.x - x, y: node.y - y })),
    lines,
  );
}

type Rect = { x: number; y: number; width: number; height: number };

/** A box in its place. `sized` is true when its size is set, not the one its texts give. */
type Placed = Rect & { box: DiagramBoxPayload; sized: boolean };

/**
 * A line from the right side of `source` to the left side of `target`, or the other way when it
 * runs `back`.
 */
type Line = {
  id: string;
  source: string;
  target: string;
  arrow: "start" | "end";
  labels: ReadonlyArray<string>;
  back: boolean;
};

/** An end of a line at a side of a box. `other` is the middle of the box at its other end. */
type End = { line: number; box: string; at: "left" | "right"; other: number };

/** A frame around the boxes of each namespace. */
const framesOf = (placed: ReadonlyArray<Placed>) =>
  [...new Set(placed.map((node) => node.box.namespace.join("/")))]
    .filter((name) => name !== "")
    .map((name) => {
      const members = placed.filter((node) => node.box.namespace.join("/") === name);
      const x = Math.min(...members.map((node) => node.x)) - FRAME_PADDING;
      const y = Math.min(...members.map((node) => node.y)) - FRAME_PADDING - FRAME_TITLE;
      return {
        id: `namespace:${name}`,
        name,
        x,
        y,
        width: Math.max(...members.map((node) => node.x + node.width)) + FRAME_PADDING - x,
        height: Math.max(...members.map((node) => node.y + node.height)) + FRAME_PADDING - y,
      };
    });

const boundsOf = (extent: ReadonlyArray<Rect>): Rect => {
  if (extent.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const x = Math.min(...extent.map((node) => node.x));
  const y = Math.min(...extent.map((node) => node.y));
  return {
    x,
    y,
    width: Math.max(...extent.map((node) => node.x + node.width)) - x,
    height: Math.max(...extent.map((node) => node.y + node.height)) - y,
  };
};

/**
 * The frames, the lines from side to side of their boxes, and the bounds of it all. Each line has a
 * point of its own on a side of a box, from the top in the order of the boxes at the other ends: an
 * arrow never ends where another line starts, and two boxes that use each other get two lines, one
 * above the other.
 */
const drawn = (placed: ReadonlyArray<Placed>, lines: ReadonlyArray<Line>) => {
  const byId = new Map(placed.map((node) => [node.box.id, node]));
  const middle = (id: string) => {
    const node = byId.get(id);
    return node === undefined ? 0 : node.y + node.height / 2;
  };
  const withEnds = lines.map((line, index) => {
    const end = (box: string, at: End["at"], other: string): End => ({
      line: index,
      box,
      at,
      other: middle(other),
    });
    return {
      line,
      start: end(line.source, line.back ? "left" : "right", line.target),
      end: end(line.target, line.back ? "right" : "left", line.source),
    };
  });
  const ends = withEnds.flatMap(({ start, end }) => [start, end]);
  const point = (end: End): Point => {
    const node = byId.get(end.box);
    if (node === undefined) {
      return { x: 0, y: 0 };
    }
    const side = ends
      .filter((other) => other.box === end.box && other.at === end.at)
      .sort((a, b) => a.other - b.other || a.line - b.line);
    const gap = Math.min(LINE_GAP, (node.height - CORNER * 2) / side.length);
    return {
      x: end.at === "left" ? node.x : node.x + node.width,
      y: node.y + node.height / 2 + (side.indexOf(end) - (side.length - 1) / 2) * gap,
    };
  };
  const frames = framesOf(placed);
  return {
    placed,
    frames,
    lines: withEnds.map(({ line, start, end }) => ({
      ...line,
      start: point(start),
      end: point(end),
    })),
    ...boundsOf([...placed, ...frames]),
  };
};

export type DiagramLayout = ReturnType<typeof drawn>;

/**
 * The value of `record` at `key`, an own key only: a box can have the name of a method of `Object`,
 * such as `constructor`.
 */
export const ownValue = <T>(
  record: Readonly<Record<string, T>> | null | undefined,
  key: string,
): T | undefined =>
  record !== null && record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * `layout` with the boxes moved and sized by `changes`, by box id. The bounds may start below 0, so
 * that nothing else moves while a box is dragged.
 */
export function arrangeDiagram(
  layout: DiagramLayout,
  changes: Readonly<Record<string, BoxChange>>,
): DiagramLayout {
  return drawn(
    layout.placed.map((node) => {
      const change = ownValue(changes, node.box.id);
      return change === undefined
        ? node
        : {
            ...node,
            x: node.x + change.dx,
            y: node.y + change.dy,
            width: change.width ?? node.width,
            height: change.height ?? node.height,
            sized: change.width !== null || change.height !== null,
          };
    }),
    layout.lines,
  );
}

/**
 * A curve from `start` to `end` that leaves and arrives level, as between two box sides. It leaves
 * to the right and arrives from the left, or the other way when it runs `back`.
 */
export function curveBetween(start: Point, end: Point, back = false) {
  const bend = (Math.abs(end.x - start.x) / 2) * (back ? -1 : 1);
  return `M${start.x},${start.y} C${start.x + bend},${start.y} ${end.x - bend},${end.y} ${end.x},${end.y}`;
}

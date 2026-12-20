// effect/Graph
//
// Nodes, each under a number, and edges between them. The library keeps one as maps it
// changes in place while a graph is built, and builds one inside a function it is given:
// that is not followed. What is read here is a graph made of a snapshot, and what such a
// graph is asked. It is kept as its nodes and its edges, in the order they were given,
// and which edges leave and reach a node is worked out from those as the library lists them.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";

// The error the library throws, and a class to make one of.
const graphError = (fields) =>
  Internal.make("GraphError", { _tag: "GraphError", name: "GraphError", ...fields });
export const GraphError = Internal.callable(graphError, { $class: true });
const missingNode = (node) => graphError({ message: `Node ${node} does not exist` });
const wrap = (type, nodes, edges) =>
  Internal.make("Graph", {
    type,
    mutable: false,
    $nodes: nodes,
    $edges: edges,
    $iterate: nodes,
    // Two are the same where they hold the same nodes and edges: an edge of a graph with
    // no direction is the same whichever end it is written from.
    $equal: [
      type,
      nodes,
      edges.map(([index, edge]) =>
        type === "directed" || edge.source <= edge.target
          ? [index, edge.source, edge.target, edge.data]
          : [index, edge.target, edge.source, edge.data],
      ),
    ],
  });
export const isGraph = (u) => Internal.is(u, "Graph");
// What a graph holds. Of what is none the library reads a field that is not there.
const nodesOf = (graph) => {
  if (!isGraph(graph)) {
    throw new TypeError("Cannot read properties of undefined");
  }
  return graph.$nodes;
};
const edgesOf = (graph) => {
  if (!isGraph(graph)) {
    throw new TypeError("Cannot read properties of undefined");
  }
  return graph.$edges;
};
const holds = (graph, nodeIndex) => nodesOf(graph).some((node) => node[0] === nodeIndex);
const edgeAt = (graph, edgeIndex) => {
  const found = edgesOf(graph).filter((edge) => edge[0] === edgeIndex);
  return found.length === 0 ? undefined : found[0][1];
};
// The edges that leave a node, in the order they were given: of a graph with no
// direction, every edge at it, and one from a node to itself twice.
const leaving = (graph, nodeIndex) => {
  let out = [];
  for (const [index, edge] of edgesOf(graph)) {
    if (edge.source === nodeIndex) out = [...out, index];
    if (graph.type === "undirected" && edge.target === nodeIndex) out = [...out, index];
  }
  return out;
};
// And the ones that reach it.
const reaching = (graph, nodeIndex) => {
  let out = [];
  for (const [index, edge] of edgesOf(graph)) {
    if (edge.target === nodeIndex) out = [...out, index];
    if (graph.type === "undirected" && edge.source === nodeIndex) out = [...out, index];
  }
  return out;
};
export const fromSnapshot = (snapshot) => {
  if (snapshot.type !== "directed" && snapshot.type !== "undirected") {
    throw graphError({ message: "Snapshot type must be directed or undirected" });
  }
  let previous = -1;
  let nodes = [];
  for (let i = 0; i < snapshot.nodes.length; i++) {
    const node = snapshot.nodes[i];
    if (node === undefined || node === null) {
      throw graphError({ message: `Node at position ${i} must be defined` });
    }
    const index = node.index;
    if (!Internal.isSafeInteger(index) || index < 0) {
      throw graphError({
        message: `Node index at position ${i} must be a non-negative safe integer`,
      });
    }
    if (index <= previous) {
      throw graphError({ message: "Node indexes must be strictly increasing" });
    }
    previous = index;
    nodes = [...nodes, [index, node.data]];
  }
  // The nodes, as they stand once all are read.
  const read = nodes;
  const known = (index) => read.some((node) => node[0] === index);
  previous = -1;
  let edges = [];
  for (let i = 0; i < snapshot.edges.length; i++) {
    const edge = snapshot.edges[i];
    if (edge === undefined || edge === null) {
      throw graphError({ message: `Edge at position ${i} must be defined` });
    }
    if (!Internal.isSafeInteger(edge.index) || edge.index < 0) {
      throw graphError({
        message: `Edge index at position ${i} must be a non-negative safe integer`,
      });
    }
    if (edge.index <= previous) {
      throw graphError({ message: "Edge indexes must be strictly increasing" });
    }
    previous = edge.index;
    if (!Internal.isSafeInteger(edge.source) || edge.source < 0) {
      throw graphError({
        message: `Edge source at position ${i} must be a non-negative safe integer`,
      });
    }
    if (!known(edge.source)) {
      throw graphError({ message: `Edge source ${edge.source} does not reference a node` });
    }
    if (!Internal.isSafeInteger(edge.target) || edge.target < 0) {
      throw graphError({
        message: `Edge target at position ${i} must be a non-negative safe integer`,
      });
    }
    if (!known(edge.target)) {
      throw graphError({ message: `Edge target ${edge.target} does not reference a node` });
    }
    edges = [...edges, [edge.index, { source: edge.source, target: edge.target, data: edge.data }]];
  }
  return wrap(snapshot.type, read, edges);
};
export const toSnapshot = (graph) => ({
  type: graph.type,
  nodes: nodesOf(graph).map(([index, data]) => ({ index, data })),
  edges: edgesOf(graph).map(([index, edge]) => ({
    index,
    source: edge.source,
    target: edge.target,
    data: edge.data,
  })),
});
export const getNode = dual(2, (graph, nodeIndex) => {
  const found = nodesOf(graph).filter((node) => node[0] === nodeIndex);
  return found.length === 0 ? Option.none() : Option.some(found[0][1]);
});
export const hasNode = dual(2, (graph, nodeIndex) => holds(graph, nodeIndex));
export const nodeCount = (graph) => nodesOf(graph).length;
export const findNode = dual(2, (graph, predicate) => {
  for (const [index, data] of nodesOf(graph)) {
    if (predicate(data)) {
      return Option.some(index);
    }
  }
  return Option.none();
});
export const findNodes = dual(2, (graph, predicate) =>
  nodesOf(graph)
    .filter(([, data]) => predicate(data))
    .map(([index]) => index),
);
export const findEdge = dual(2, (graph, predicate) => {
  for (const [edgeIndex, edgeData] of edgesOf(graph)) {
    if (predicate(edgeData.data, edgeData.source, edgeData.target)) {
      return Option.some(edgeIndex);
    }
  }
  return Option.none();
});
export const findEdges = dual(2, (graph, predicate) =>
  edgesOf(graph)
    .filter(([, edgeData]) => predicate(edgeData.data, edgeData.source, edgeData.target))
    .map(([edgeIndex]) => edgeIndex),
);
export const getEdge = dual(2, (graph, edgeIndex) => {
  const edge = edgeAt(graph, edgeIndex);
  return edge === undefined
    ? Option.none()
    : Option.some({ source: edge.source, target: edge.target, data: edge.data });
});
export const hasEdge = dual(3, (graph, source, target) => {
  for (const edgeIndex of leaving(graph, source)) {
    const edge = edgeAt(graph, edgeIndex);
    const neighbor =
      graph.type === "undirected" && edge.target === source ? edge.source : edge.target;
    if (neighbor === target) {
      return true;
    }
  }
  return false;
});
export const edgeCount = (graph) => edgesOf(graph).length;
// A list with what is the same as the one before it left out.
const once = (indexes) => indexes.filter((index, at) => at === 0 || indexes[at - 1] !== index);
export const incidentEdges = dual(2, (graph, nodeIndex) => {
  if (!holds(graph, nodeIndex)) {
    throw missingNode(nodeIndex);
  }
  const outgoing = leaving(graph, nodeIndex);
  if (graph.type === "undirected") {
    return once(outgoing);
  }
  // Both are in the order of their numbers: together, each once, in that order.
  const incoming = reaching(graph, nodeIndex);
  return edgesOf(graph)
    .map(([index]) => index)
    .filter((index) => outgoing.includes(index) || incoming.includes(index));
});
export const outgoingEdges = dual(2, (graph, nodeIndex) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot get outgoing edges of undirected graph" });
  }
  if (!holds(graph, nodeIndex)) {
    throw missingNode(nodeIndex);
  }
  return leaving(graph, nodeIndex);
});
export const incomingEdges = dual(2, (graph, nodeIndex) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot get incoming edges of undirected graph" });
  }
  if (!holds(graph, nodeIndex)) {
    throw missingNode(nodeIndex);
  }
  return reaching(graph, nodeIndex);
});
export const edgesBetween = dual(3, (graph, source, target) => {
  if (!holds(graph, source)) {
    throw missingNode(source);
  }
  if (!holds(graph, target)) {
    throw missingNode(target);
  }
  return once(leaving(graph, source)).filter((edgeIndex) => {
    const edge = edgeAt(graph, edgeIndex);
    const neighbor =
      graph.type === "undirected" && edge.target === source ? edge.source : edge.target;
    return neighbor === target;
  });
});
export const degree = dual(2, (graph, nodeIndex) => {
  if (graph.type === "directed") {
    throw graphError({ message: "Cannot get degree of directed graph" });
  }
  if (!holds(graph, nodeIndex)) {
    throw missingNode(nodeIndex);
  }
  return leaving(graph, nodeIndex).length;
});
export const outDegree = dual(2, (graph, nodeIndex) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot get outgoing edges of undirected graph" });
  }
  if (!holds(graph, nodeIndex)) {
    throw missingNode(nodeIndex);
  }
  return leaving(graph, nodeIndex).length;
});
export const inDegree = dual(2, (graph, nodeIndex) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot get incoming edges of undirected graph" });
  }
  if (!holds(graph, nodeIndex)) {
    throw missingNode(nodeIndex);
  }
  return reaching(graph, nodeIndex).length;
});
// Each thing of a list once, where it is first met.
const firsts = (items) => items.filter((item, at) => items.indexOf(item) === at);
const directedNeighbors = (graph, nodeIndex, direction) =>
  firsts(
    (direction === "incoming" ? reaching(graph, nodeIndex) : leaving(graph, nodeIndex)).map(
      (edgeIndex) => {
        const edge = edgeAt(graph, edgeIndex);
        return direction === "incoming" ? edge.source : edge.target;
      },
    ),
  );
const undirectedNeighbors = (graph, nodeIndex) =>
  firsts(
    leaving(graph, nodeIndex).map((edgeIndex) => {
      const edge = edgeAt(graph, edgeIndex);
      return edge.source === nodeIndex ? edge.target : edge.source;
    }),
  );
export const neighbors = dual(2, (graph, nodeIndex) => {
  if (graph.type === "undirected") {
    return undirectedNeighbors(graph, nodeIndex);
  }
  return directedNeighbors(graph, nodeIndex, "outgoing");
});
export const successors = dual(2, (graph, nodeIndex) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot get successors of undirected graph" });
  }
  return directedNeighbors(graph, nodeIndex, "outgoing");
});
export const predecessors = dual(2, (graph, nodeIndex) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot get predecessors of undirected graph" });
  }
  return directedNeighbors(graph, nodeIndex, "incoming");
});
export const neighborsDirected = dual(3, (graph, nodeIndex, direction) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot get directed neighbors of undirected graph" });
  }
  return directedNeighbors(graph, nodeIndex, direction);
});

// A graph made of nodes and edges in the order given, each numbered from nought as the
// library numbers what is added to one.
const built = (type, datas, ends) =>
  wrap(
    type,
    datas.map((data, index) => [index, data]),
    ends.map(([source, target, data], index) => [index, { source, target, data }]),
  );
const sameKind = (self, that) => {
  if (self.type !== that.type) {
    throw graphError({ message: `Cannot combine ${self.type} and ${that.type} graphs` });
  }
};
// The nodes next to one, by the edges that leave it and then, where both ways are asked
// of a graph with a direction, by the ones that reach it: one for each edge.
const beside = (graph, nodeIndex, direction) => {
  const others = (edgeIndexes, end) =>
    edgeIndexes.map((edgeIndex) => end(edgeAt(graph, edgeIndex)));
  if (graph.type === "undirected") {
    return others(leaving(graph, nodeIndex), (edge) =>
      edge.source === nodeIndex ? edge.target : edge.source,
    );
  }
  const out = () => others(leaving(graph, nodeIndex), (edge) => edge.target);
  const into = () => others(reaching(graph, nodeIndex), (edge) => edge.source);
  return direction === "incoming"
    ? into()
    : direction === "undirected"
      ? [...out(), ...into()]
      : out();
};
const traversalRadius = (radius, defaultRadius) => {
  const value = radius ?? defaultRadius;
  if (value !== Infinity && (!Internal.isInteger(value) || value < 0)) {
    throw graphError({ message: "Traversal radius must be a non-negative integer or Infinity" });
  }
  return value;
};
const traversalStarts = (graph, start) => {
  if (start === undefined) {
    return [];
  }
  const starts = Internal.list(start);
  for (const nodeIndex of starts) {
    if (!holds(graph, nodeIndex)) {
      throw missingNode(nodeIndex);
    }
  }
  return starts;
};
// Every node within so many edges of where a walk starts.
const within = (graph, starts, direction, radius) => {
  let queue = firsts(starts);
  let depths = queue.map(() => 0);
  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    const depth = depths[head];
    head++;
    if (depth < radius) {
      for (const neighbor of beside(graph, current, direction)) {
        if (!queue.includes(neighbor)) {
          queue = [...queue, neighbor];
          depths = [...depths, depth + 1];
        }
      }
    }
  }
  return queue;
};
// What walks a graph: the nodes it comes to, in order, each with what it holds.
const walkerOf = (pairs) =>
  Internal.make("Walker", {
    visit: (f) =>
      Internal.make("Iterable", { $iterate: pairs.map(([index, data]) => f(index, data)) }),
    $iterate: pairs,
  });
const walking = (graph, indexes) =>
  walkerOf(
    indexes.map((index) => [index, nodesOf(graph).filter((node) => node[0] === index)[0][1]]),
  );
export const Walker = Internal.callable(
  (visit) => walkerOf(Internal.list(visit((index, data) => [index, data]))),
  { $class: true },
);
export const indices = (walker) => walker.visit((index, _) => index);
export const values = (walker) => walker.visit((_, data) => data);
export const entries = (walker) => walker.visit((index, data) => [index, data]);
export const dfs = dual(
  (args) => isGraph(args[0]),
  (graph, config = {}) => {
    const radius = traversalRadius(config.radius, Infinity);
    const start = traversalStarts(graph, config.start);
    const direction = config.direction ?? "outgoing";
    const reached = radius === Infinity ? undefined : within(graph, start, direction, radius);
    let stack = [];
    for (let i = start.length - 1; i >= 0; i--) {
      stack = [...stack, start[i]];
    }
    let yielded = [];
    while (stack.length > 0) {
      const current = stack[stack.length - 1];
      stack = stack.slice(0, stack.length - 1);
      if (yielded.includes(current)) {
        continue;
      }
      const next = beside(graph, current, direction);
      for (let i = next.length - 1; i >= 0; i--) {
        const neighbor = next[i];
        if ((reached === undefined || reached.includes(neighbor)) && !yielded.includes(neighbor)) {
          stack = [...stack, neighbor];
        }
      }
      yielded = [...yielded, current];
    }
    return walking(graph, yielded);
  },
);
export const bfs = dual(
  (args) => isGraph(args[0]),
  (graph, config = {}) => {
    const radius = traversalRadius(config.radius, Infinity);
    const start = traversalStarts(graph, config.start);
    const direction = config.direction ?? "outgoing";
    return walking(graph, within(graph, start, direction, radius));
  },
);
// The nodes below one, then it: each once, those reached first by the edges that leave it.
const after = (graph, node, direction, reached, found) => {
  if ((reached !== undefined && !reached.includes(node)) || found.discovered.includes(node)) {
    return found;
  }
  let state = { discovered: [...found.discovered, node], out: found.out };
  for (const neighbor of beside(graph, node, direction)) {
    state = after(graph, neighbor, direction, reached, state);
  }
  return { discovered: state.discovered, out: [...state.out, node] };
};
export const dfsPostOrder = dual(
  (args) => isGraph(args[0]),
  (graph, config = {}) => {
    const radius = traversalRadius(config.radius, Infinity);
    const start = traversalStarts(graph, config.start);
    const direction = config.direction ?? "outgoing";
    const reached = radius === Infinity ? undefined : within(graph, start, direction, radius);
    let found = { discovered: [], out: [] };
    for (const node of start) {
      found = after(graph, node, direction, reached, found);
    }
    return walking(graph, found.out);
  },
);
// The nodes in an order where each comes after every node with an edge to it: those
// asked for first, then the rest that nothing reaches, and each other once nothing left
// reaches it. All of them, where no edges go round.
const ordered = (graph, initials) => {
  const all = nodesOf(graph).map((node) => node[0]);
  let degrees = all.map((node) => reaching(graph, node).length);
  let queue = [...initials];
  for (let at = 0; at < all.length; at++) {
    if (degrees[at] === 0 && !initials.includes(all[at])) {
      queue = [...queue, all[at]];
    }
  }
  let out = [];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head++;
    if (out.includes(current)) {
      continue;
    }
    out = [...out, current];
    for (const neighbor of beside(graph, current, "outgoing")) {
      if (!out.includes(neighbor)) {
        const at = all.indexOf(neighbor);
        const degree = degrees[at] - 1;
        degrees = degrees.map((held, i) => (i === at ? degree : held));
        if (degree === 0) {
          queue = [...queue, neighbor];
        }
      }
    }
  }
  return out;
};
// Whether no edges of a graph go round: with a direction, where every node can be put
// after what reaches it; without one, where no edge joins two nodes already joined.
export const isAcyclic = (graph) => {
  if (graph.type === "directed") {
    return ordered(graph, []).length === nodesOf(graph).length;
  }
  let groups = nodesOf(graph).map((node) => [node[0]]);
  for (const [, edge] of edgesOf(graph)) {
    const from = groups.filter((group) => group.includes(edge.source))[0];
    const to = groups.filter((group) => group.includes(edge.target))[0];
    if (from[0] === to[0]) {
      return false;
    }
    groups = [
      ...groups.filter((group) => group[0] !== from[0] && group[0] !== to[0]),
      [...from, ...to],
    ];
  }
  return true;
};
export const topo = dual(
  (args) => isGraph(args[0]),
  (graph, config = {}) => {
    if (graph.type === "undirected") {
      throw graphError({ message: "Cannot perform topological sort on undirected graph" });
    }
    if (!isAcyclic(graph)) {
      throw graphError({ message: "Cannot perform topological sort on cyclic graph" });
    }
    const initials = Internal.list(config.initials ?? []);
    for (const nodeIndex of initials) {
      if (!holds(graph, nodeIndex)) {
        throw missingNode(nodeIndex);
      }
    }
    for (const initial of initials) {
      if (reaching(graph, initial).length !== 0) {
        throw graphError({ message: `Initial node ${initial} has incoming edges` });
      }
    }
    return walking(graph, ordered(graph, initials));
  },
);
export const nodes = (graph) => walkerOf(nodesOf(graph));
export const edges = (graph) =>
  walkerOf(
    edgesOf(graph).map(([index, edge]) => [
      index,
      { source: edge.source, target: edge.target, data: edge.data },
    ]),
  );
export const externals = dual(
  (args) => isGraph(args[0]),
  (graph, config = {}) => {
    const direction = config.direction ?? "outgoing";
    return walkerOf(
      nodesOf(graph).filter(
        ([index]) =>
          (direction === "incoming" ? reaching(graph, index) : leaving(graph, index)).length === 0,
      ),
    );
  },
);
export const inducedSubgraph = dual(2, (self, nodeIndices) => {
  const selected = Internal.list(nodeIndices);
  for (const nodeIndex of selected) {
    if (!holds(self, nodeIndex)) {
      throw missingNode(nodeIndex);
    }
  }
  return wrap(
    self.type,
    nodesOf(self).filter(([index]) => selected.includes(index)),
    edgesOf(self).filter(
      ([, edge]) => selected.includes(edge.source) && selected.includes(edge.target),
    ),
  );
});
export const sum = dual(2, (self, that) => {
  sameKind(self, that);
  const before = nodesOf(self).length;
  const place = (graph, by) => (index) =>
    by +
    nodesOf(graph)
      .map((node) => node[0])
      .indexOf(index);
  const ends = (graph, by) =>
    edgesOf(graph).map(([, edge]) => [
      place(graph, by)(edge.source),
      place(graph, by)(edge.target),
      edge.data,
    ]);
  return built(
    self.type,
    [...nodesOf(self), ...nodesOf(that)].map((node) => node[1]),
    [...ends(self, 0), ...ends(that, before)],
  );
});
export const complement = dual(2, (self, createEdge) => {
  const all = nodesOf(self);
  let ends = [];
  for (let i = 0; i < all.length; i++) {
    const next = beside(self, all[i][0], "outgoing");
    for (let j = self.type === "undirected" ? i + 1 : 0; j < all.length; j++) {
      if (i === j || next.includes(all[j][0])) {
        continue;
      }
      ends = [...ends, [i, j, createEdge(all[i][1], all[j][1])]];
    }
  }
  return built(
    self.type,
    all.map((node) => node[1]),
    ends,
  );
});
export const neighborhood = dual(
  (args) => isGraph(args[0]),
  (self, nodeIndex, options) => {
    const radius = traversalRadius(options?.radius, 1);
    const direction = options?.direction ?? "outgoing";
    if (!holds(self, nodeIndex)) {
      throw missingNode(nodeIndex);
    }
    const reached = within(self, [nodeIndex], direction, radius);
    return built(
      self.type,
      reached.map((index) => nodesOf(self).filter((node) => node[0] === index)[0][1]),
      edgesOf(self)
        .filter(([, edge]) => reached.includes(edge.source) && reached.includes(edge.target))
        .map(([, edge]) => [reached.indexOf(edge.source), reached.indexOf(edge.target), edge.data]),
    );
  },
);

// effect/Graph
//
// Nodes, each under a number, and edges between them. The library keeps one as maps it
// changes in place while a graph is built, and builds one inside a function it is given:
// that is not followed. What is read here is a graph made of a snapshot, and what such a
// graph is asked. It is kept as its nodes and its edges, in the order they were given,
// and which edges leave and reach a node is worked out from those as the library lists them.
import * as Equal from "./Equal.ts";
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
//= export indices
//= export values
//= export entries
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

// What is joined to what. Each of these goes through a graph the way the library does, so
// that what it lists is in the library's order.
const idsOf = (graph) => nodesOf(graph).map((node) => node[0]);
export const hasPath = dual(
  (args) => isGraph(args[0]),
  (graph, source, target, options) => {
    if (!holds(graph, source)) {
      throw missingNode(source);
    }
    if (!holds(graph, target)) {
      throw missingNode(target);
    }
    if (source === target) {
      return true;
    }
    const direction = graph.type === "undirected" ? "outgoing" : (options?.direction ?? "outgoing");
    return within(graph, [source], direction, Infinity).includes(target);
  },
);
// Whether every node is reached from the first, by the edges of one direction.
const reachesAll = (graph, direction) => {
  const all = idsOf(graph);
  return all.length === 0 || within(graph, [all[0]], direction, Infinity).length === all.length;
};
export const isConnected = (graph) => {
  if (graph.type === "directed") {
    throw graphError({ message: "Cannot find connected components of directed graph" });
  }
  return reachesAll(graph, "outgoing");
};
export const isWeaklyConnected = (graph) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot find weakly connected components of undirected graph" });
  }
  return reachesAll(graph, "undirected");
};
export const isStronglyConnected = (graph) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot find strongly connected components of undirected graph" });
  }
  return reachesAll(graph, "outgoing") && reachesAll(graph, "incoming");
};
export const isTree = (graph) => {
  if (graph.type === "directed") {
    throw graphError({ message: "Cannot determine tree status of directed graph" });
  }
  const count = nodeCount(graph);
  return count > 0 && edgeCount(graph) === count - 1 && isConnected(graph);
};
export const isBipartite = (graph) => {
  if (graph.type === "directed") {
    throw graphError({ message: "Cannot determine bipartite status of directed graph" });
  }
  // Each node met is put on one side, and what is next to it on the other.
  let sides = [];
  const sideOf = (held, node) => {
    const found = held.filter((pair) => pair[0] === node);
    return found.length === 0 ? -1 : found[0][1];
  };
  for (const start of idsOf(graph)) {
    if (sideOf(sides, start) !== -1) {
      continue;
    }
    sides = [...sides, [start, 0]];
    let queue = [start];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head];
      head++;
      const side = sideOf(sides, current);
      for (const neighbor of beside(graph, current, "outgoing")) {
        const other = sideOf(sides, neighbor);
        if (other === -1) {
          sides = [...sides, [neighbor, side === 0 ? 1 : 0]];
          queue = [...queue, neighbor];
        } else if (other === side) {
          return false;
        }
      }
    }
  }
  return true;
};
// The nodes joined to each other, a group at a time: each group in the order a walk that
// takes the node met last comes to them.
const groupsBy = (graph, starts, next) => {
  let visited = [];
  let components = [];
  for (const start of starts) {
    if (visited.includes(start)) {
      continue;
    }
    let component = [];
    let stack = [start];
    while (stack.length > 0) {
      const current = stack[stack.length - 1];
      stack = stack.slice(0, stack.length - 1);
      if (visited.includes(current)) {
        continue;
      }
      visited = [...visited, current];
      component = [...component, current];
      for (const neighbor of next(current)) {
        if (!visited.includes(neighbor)) {
          stack = [...stack, neighbor];
        }
      }
    }
    components = [...components, component];
  }
  return components;
};
export const connectedComponents = (graph) => {
  if (graph.type === "directed") {
    throw graphError({ message: "Cannot find connected components of directed graph" });
  }
  // A node next to another by two edges is taken once.
  return groupsBy(graph, idsOf(graph), (current) => firsts(beside(graph, current, "outgoing")));
};
export const weaklyConnectedComponents = (graph) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot find weakly connected components of undirected graph" });
  }
  return groupsBy(graph, idsOf(graph), (current) => beside(graph, current, "undirected"));
};
export const stronglyConnectedComponents = (graph) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot find strongly connected components of undirected graph" });
  }
  // The order a walk along the edges leaves the nodes in, and then, from the one left
  // last, the nodes that reach each other against the edges.
  let found = { discovered: [], out: [] };
  for (const node of idsOf(graph)) {
    found = after(graph, node, "outgoing", undefined, found);
  }
  let finished = [];
  for (let i = found.out.length - 1; i >= 0; i--) {
    finished = [...finished, found.out[i]];
  }
  return groupsBy(graph, finished, (current) => beside(graph, current, "incoming"));
};
// The first way round a walk finds: the nodes on it, the first written again at the end,
// and the edges between them.
export const findCycle = (graph) => {
  const read = (held, key, otherwise) => {
    const found = held.filter((pair) => pair[0] === key);
    return found.length === 0 ? otherwise : found[found.length - 1][1];
  };
  let colors = [];
  let parentNodes = [];
  let parentEdges = [];
  for (const start of idsOf(graph)) {
    if (read(colors, start, 0) !== 0) {
      continue;
    }
    colors = [...colors, [start, 1]];
    let stack = [[start, 0]];
    while (stack.length > 0) {
      const [node, position] = stack[stack.length - 1];
      const adjacency = leaving(graph, node);
      if (position >= adjacency.length) {
        colors = [...colors, [node, 2]];
        stack = stack.slice(0, stack.length - 1);
        continue;
      }
      const edgeIndex = adjacency[position];
      stack = [...stack.slice(0, stack.length - 1), [node, position + 1]];
      if (graph.type === "undirected" && read(parentEdges, node, undefined) === edgeIndex) {
        continue;
      }
      const edge = edgeAt(graph, edgeIndex);
      const neighbor =
        graph.type === "undirected" && edge.target === node ? edge.source : edge.target;
      const color = read(colors, neighbor, 0);
      if (color === 1) {
        let path = [node];
        let edges = [];
        let cursor = node;
        while (cursor !== neighbor) {
          edges = [read(parentEdges, cursor, undefined), ...edges];
          cursor = read(parentNodes, cursor, undefined);
          path = [cursor, ...path];
        }
        return Option.some({ path: [...path, neighbor], edges: [...edges, edgeIndex] });
      }
      if (color === 0) {
        colors = [...colors, [neighbor, 1]];
        parentNodes = [...parentNodes, [neighbor, node]];
        parentEdges = [...parentEdges, [neighbor, edgeIndex]];
        stack = [...stack, [neighbor, 0]];
      }
    }
  }
  return Option.none();
};

// The cheapest way from one node to another. What the library keeps in arrays by a node's
// place is kept here in lists of pairs, read and written in the library's order, so that
// where two ways cost the same the one found is the library's.
const got = (held, key, otherwise) => {
  const found = held.filter((pair) => pair[0] === key);
  return found.length === 0 ? otherwise : found[0][1];
};
const put = (held, key, value) => [...held.filter((pair) => pair[0] !== key), [key, value]];
// The edges that leave a node, each with the node it leads to.
const ways = (graph, node) =>
  leaving(graph, node).map((edgeIndex) => {
    const edge = edgeAt(graph, edgeIndex);
    return [
      edgeIndex,
      graph.type === "undirected" && edge.source !== node ? edge.source : edge.target,
    ];
  });
// A way back from a node, by where each was come to from: the nodes, the edges between
// them, and what each edge holds.
const traced = (graph, target, previousNode, previousEdge) => {
  let path = [];
  let edges = [];
  let costs = [];
  let current = target;
  let left = nodesOf(graph).length;
  while (current !== undefined) {
    if (left === 0) {
      return undefined;
    }
    left--;
    path = [current, ...path];
    const edge = got(previousEdge, current, undefined);
    if (edge !== undefined) {
      edges = [edge, ...edges];
      costs = [edgeAt(graph, edge).data, ...costs];
    }
    current = got(previousNode, current, undefined);
  }
  return { path, edges, costs };
};
export const dijkstra = dual(2, (graph, config) => {
  if (!holds(graph, config.source)) {
    throw missingNode(config.source);
  }
  if (!holds(graph, config.target)) {
    throw missingNode(config.target);
  }
  const weights = edgesOf(graph).map(([index, edge]) => {
    const weight = config.cost(edge.data);
    if (weight !== weight || weight < 0) {
      throw graphError({ message: "Dijkstra's algorithm requires non-negative edge weights" });
    }
    return [index, weight];
  });
  if (config.source === config.target) {
    return Option.some({ path: [config.source], edges: [], distance: 0, costs: [] });
  }
  let distances = [[config.source, 0]];
  let previousNode = [];
  let previousEdge = [];
  let visited = [];
  // What is waiting, each node once: the nearest is taken, and of two as near the one
  // put there first.
  let waiting = [[config.source, 0, 0]];
  let sequence = 1;
  while (waiting.length > 0) {
    let next = waiting[0];
    for (const entry of waiting) {
      if (entry[1] < next[1] || (entry[1] === next[1] && entry[2] < next[2])) {
        next = entry;
      }
    }
    const currentNode = next[0];
    const currentDistance = next[1];
    waiting = waiting.filter((entry) => entry[0] !== currentNode);
    if (visited.includes(currentNode)) {
      continue;
    }
    visited = [...visited, currentNode];
    if (currentNode === config.target) {
      break;
    }
    for (const [edge, neighbor] of ways(graph, currentNode)) {
      const weight = got(weights, edge, 0);
      const nextDistance = currentDistance + weight;
      if (weight !== Infinity && !Internal.isFinite(nextDistance)) {
        throw graphError({
          message: "Dijkstra distance calculation exceeded the finite number range",
        });
      }
      if (nextDistance < got(distances, neighbor, Infinity)) {
        distances = put(distances, neighbor, nextDistance);
        previousNode = put(previousNode, neighbor, currentNode);
        previousEdge = put(previousEdge, neighbor, edge);
        if (!visited.includes(neighbor)) {
          waiting = [
            ...waiting.filter((entry) => entry[0] !== neighbor),
            [neighbor, nextDistance, sequence],
          ];
          sequence++;
        }
      }
    }
  }
  const distance = got(distances, config.target, Infinity);
  if (distance === Infinity) {
    return Option.none();
  }
  const way = traced(graph, config.target, previousNode, previousEdge);
  return Option.some({ path: way.path, edges: way.edges, distance, costs: way.costs });
});
export const bellmanFord = dual(2, (graph, config) => {
  if (!holds(graph, config.source)) {
    throw missingNode(config.source);
  }
  if (!holds(graph, config.target)) {
    throw missingNode(config.target);
  }
  const all = edgesOf(graph).map(([index, edge]) => {
    const weight = config.cost(edge.data);
    if (weight !== weight || weight === -Infinity) {
      throw graphError({
        message: "Bellman-Ford algorithm does not support NaN or -Infinity edge weights",
      });
    }
    return [index, edge.source, edge.target, weight];
  });
  const addWeight = (distance, weight) => {
    if (distance === Infinity || weight === Infinity) {
      return Infinity;
    }
    const candidate = distance + weight;
    if (!Internal.isFinite(candidate)) {
      throw graphError({
        message: "Bellman-Ford distance calculation exceeded the finite number range",
      });
    }
    return candidate;
  };
  const both = graph.type === "undirected";
  let distances = [[config.source, 0]];
  let previousNode = [];
  let previousEdge = [];
  const count = nodesOf(graph).length;
  for (let iteration = 0; iteration < count - 1; iteration++) {
    let hasUpdate = false;
    for (const [edge, edgeSource, edgeTarget, weight] of all) {
      const candidate = addWeight(got(distances, edgeSource, Infinity), weight);
      if (candidate < got(distances, edgeTarget, Infinity)) {
        distances = put(distances, edgeTarget, candidate);
        previousNode = put(previousNode, edgeTarget, edgeSource);
        previousEdge = put(previousEdge, edgeTarget, edge);
        hasUpdate = true;
      }
      if (both && edgeSource !== edgeTarget) {
        const reverseCandidate = addWeight(got(distances, edgeTarget, Infinity), weight);
        if (reverseCandidate < got(distances, edgeSource, Infinity)) {
          distances = put(distances, edgeSource, reverseCandidate);
          previousNode = put(previousNode, edgeSource, edgeTarget);
          previousEdge = put(previousEdge, edgeSource, edge);
          hasUpdate = true;
        }
      }
    }
    if (!hasUpdate) {
      break;
    }
  }
  // What a way round that costs less than nothing still makes cheaper, and all it leads to.
  let affected = [];
  for (const [, edgeSource, edgeTarget, weight] of all) {
    if (
      addWeight(got(distances, edgeSource, Infinity), weight) <
        got(distances, edgeTarget, Infinity) &&
      !affected.includes(edgeTarget)
    ) {
      affected = [...affected, edgeTarget];
    }
    if (
      both &&
      edgeSource !== edgeTarget &&
      addWeight(got(distances, edgeTarget, Infinity), weight) <
        got(distances, edgeSource, Infinity) &&
      !affected.includes(edgeSource)
    ) {
      affected = [...affected, edgeSource];
    }
  }
  let head = 0;
  while (head < affected.length) {
    const node = affected[head];
    head++;
    for (const [edge, neighbor] of ways(graph, node)) {
      if (
        all.filter((held) => held[0] === edge)[0][3] !== Infinity &&
        !affected.includes(neighbor)
      ) {
        affected = [...affected, neighbor];
      }
    }
  }
  if (affected.includes(config.target)) {
    throw graphError({ message: `Negative cycle affects path to node ${config.target}` });
  }
  const distance = got(distances, config.target, Infinity);
  if (distance === Infinity) {
    return Option.none();
  }
  const way = traced(graph, config.target, previousNode, previousEdge);
  if (way === undefined) {
    throw graphError({ message: `Negative cycle affects path to node ${config.target}` });
  }
  return Option.some({ path: way.path, edges: way.edges, distance, costs: way.costs });
});

// A graph written out for a program that draws one.
const orElse = (given, otherwise) => (given === undefined ? otherwise : given);
const escapeGraphVizString = (value) =>
  value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r\n|\r|\n/g, "\\n");
export const toGraphViz = dual(
  (args) => isGraph(args[0]),
  (graph, options) => {
    const edgeLabel = orElse(options?.edgeLabel, (data) => Internal.string(data));
    const graphName = orElse(options?.graphName, "G");
    const nodeLabel = orElse(options?.nodeLabel, (data) => Internal.string(data));
    const isDirected = graph.type === "directed";
    const graphType = isDirected ? "digraph" : "graph";
    const edgeOperator = isDirected ? "->" : "--";
    const graphId = `"${escapeGraphVizString(graphName)}"`;
    return [
      `${graphType} ${graphId} {`,
      ...nodesOf(graph).map(
        ([nodeIndex, nodeData]) =>
          `  "${nodeIndex}" [label="${escapeGraphVizString(nodeLabel(nodeData))}"];`,
      ),
      ...edgesOf(graph).map(
        ([, edgeData]) =>
          `  "${edgeData.source}" ${edgeOperator} "${edgeData.target}" [label="${escapeGraphVizString(edgeLabel(edgeData.data))}"];`,
      ),
      "}",
    ].join("\n");
  },
);
const escapeMermaidLabel = (label) => {
  return label
    .replace(/#/g, "#35;")
    .replace(/"/g, "#quot;")
    .replace(/</g, "#lt;")
    .replace(/>/g, "#gt;")
    .replace(/&/g, "#amp;")
    .replace(/\[/g, "#91;")
    .replace(/\]/g, "#93;")
    .replace(/\{/g, "#123;")
    .replace(/\}/g, "#125;")
    .replace(/\(/g, "#40;")
    .replace(/\)/g, "#41;")
    .replace(/\|/g, "#124;")
    .replace(/\\/g, "#92;")
    .replace(/\r\n|\r|\n/g, "<br/>");
};
const formatMermaidNode = (nodeId, label, shape) => {
  switch (shape) {
    case "rectangle":
      return `${nodeId}["${label}"]`;
    case "rounded":
      return `${nodeId}("${label}")`;
    case "circle":
      return `${nodeId}(("${label}"))`;
    case "diamond":
      return `${nodeId}{"${label}"}`;
    case "hexagon":
      return `${nodeId}{{"${label}"}}`;
    case "stadium":
      return `${nodeId}(["${label}"])`;
    case "subroutine":
      return `${nodeId}[["${label}"]]`;
    case "cylindrical":
      return `${nodeId}[("${label}")]`;
    default:
      return `${nodeId}["${label}"]`;
  }
};
export const toMermaid = dual(
  (args) => isGraph(args[0]),
  (graph, options) => {
    const direction = orElse(options?.direction, "TD");
    const edgeLabel = orElse(options?.edgeLabel, (data) => Internal.string(data));
    const nodeLabel = orElse(options?.nodeLabel, (data) => Internal.string(data));
    const nodeShape = orElse(options?.nodeShape, () => "rectangle");
    const finalDiagramType =
      options?.diagramType ?? (graph.type === "directed" ? "flowchart" : "graph");
    const edgeOperator = finalDiagramType === "flowchart" ? "-->" : "---";
    return [
      `${finalDiagramType} ${direction}`,
      ...nodesOf(graph).map(([nodeIndex, nodeData]) => {
        const label = escapeMermaidLabel(nodeLabel(nodeData));
        return `  ${formatMermaidNode(`${nodeIndex}`, label, nodeShape(nodeData))}`;
      }),
      ...edgesOf(graph).map(([, edgeData]) => {
        const label = escapeMermaidLabel(edgeLabel(edgeData.data));
        return label
          ? `  ${edgeData.source} ${edgeOperator}|"${label}"| ${edgeData.target}`
          : `  ${edgeData.source} ${edgeOperator} ${edgeData.target}`;
      }),
    ].join("\n");
  },
);
export const astar = dual(2, (graph, config) => {
  if (!holds(graph, config.source)) {
    throw missingNode(config.source);
  }
  if (!holds(graph, config.target)) {
    throw missingNode(config.target);
  }
  const dataOf = (node) => nodesOf(graph).filter((held) => held[0] === node)[0][1];
  const targetNodeData = dataOf(config.target);
  const weights = edgesOf(graph).map(([index, edge]) => {
    const weight = config.cost(edge.data);
    if (weight !== weight || weight < 0) {
      throw graphError({ message: "A* algorithm requires non-negative edge weights" });
    }
    return [index, weight];
  });
  const getHeuristic = (nodeData) => {
    const value = config.heuristic(nodeData, targetNodeData);
    if (!Internal.isFinite(value)) {
      throw graphError({ message: "A* algorithm requires finite heuristic values" });
    }
    return value;
  };
  if (config.source === config.target) {
    getHeuristic(dataOf(config.source));
    return Option.some({ path: [config.source], edges: [], distance: 0, costs: [] });
  }
  let scores = [[config.source, 0]];
  let previousNode = [];
  let previousEdge = [];
  let visited = [];
  // What is waiting, a node as many times as it was made cheaper: the one that looks
  // nearest the end is taken, and of two alike the one put there first.
  let waiting = [[config.source, getHeuristic(dataOf(config.source)), 0]];
  let sequence = 1;
  while (waiting.length > 0) {
    let next = waiting[0];
    for (const entry of waiting) {
      if (entry[1] < next[1] || (entry[1] === next[1] && entry[2] < next[2])) {
        next = entry;
      }
    }
    const taken = next[2];
    const current = next[0];
    waiting = waiting.filter((entry) => entry[2] !== taken);
    if (visited.includes(current)) {
      continue;
    }
    visited = [...visited, current];
    if (current === config.target) {
      break;
    }
    const currentScore = got(scores, current, Infinity);
    for (const [edge, neighbor] of ways(graph, current)) {
      if (visited.includes(neighbor)) {
        continue;
      }
      const weight = got(weights, edge, 0);
      const tentativeScore = currentScore + weight;
      if (weight !== Infinity && !Internal.isFinite(tentativeScore)) {
        throw graphError({ message: "A* distance calculation exceeded the finite number range" });
      }
      if (tentativeScore < got(scores, neighbor, Infinity)) {
        scores = put(scores, neighbor, tentativeScore);
        previousNode = put(previousNode, neighbor, current);
        previousEdge = put(previousEdge, neighbor, edge);
        const priority = tentativeScore + getHeuristic(dataOf(neighbor));
        if (!Internal.isFinite(priority)) {
          throw graphError({ message: "A* priority calculation exceeded the finite number range" });
        }
        waiting = [...waiting, [neighbor, priority, sequence]];
        sequence++;
      }
    }
  }
  const distance = got(scores, config.target, Infinity);
  if (distance === Infinity) {
    return Option.none();
  }
  const way = traced(graph, config.target, previousNode, previousEdge);
  return Option.some({ path: way.path, edges: way.edges, distance, costs: way.costs });
});
// The cheapest edges that join every node that can be joined: each taken in the order of
// its cost, the earlier of two that cost the same first, where it joins two nodes not
// joined yet.
export const minimumSpanningForest = dual(2, (graph, cost) => {
  if (graph.type === "directed") {
    throw graphError({ message: "Cannot find minimum spanning forest of directed graph" });
  }
  let weighted = [];
  for (const [index, edge] of edgesOf(graph)) {
    const weight = cost(edge.data);
    if (weight !== weight || weight === -Infinity) {
      throw graphError({
        message: "Minimum spanning forest does not support NaN or -Infinity edge weights",
      });
    }
    if (weight !== Infinity) {
      weighted = [...weighted, [index, weight]];
    }
  }
  const inOrder = Internal.sort(weighted, (self, that) => self[1] - that[1]);
  let groups = idsOf(graph).map((node) => [node]);
  let selected = [];
  for (const [index] of inOrder) {
    const edge = edgeAt(graph, index);
    const from = groups.filter((group) => group.includes(edge.source))[0];
    const to = groups.filter((group) => group.includes(edge.target))[0];
    if (from[0] === to[0]) {
      continue;
    }
    selected = [...selected, index];
    groups = [
      ...groups.filter((group) => group[0] !== from[0] && group[0] !== to[0]),
      [...from, ...to],
    ];
  }
  return wrap(
    "undirected",
    nodesOf(graph),
    edgesOf(graph).filter(([index]) => selected.includes(index)),
  );
});
// Where a graph with no direction comes apart. An edge is a bridge where nothing else
// joins its two ends, and a node cuts the graph where two nodes next to it are joined
// only through it. The library finds both in one walk: here each is asked of the graph.
const undirectedOnly = (graph) => {
  if (graph.type === "directed") {
    throw graphError({ message: "Cannot analyze undirected connectivity of directed graph" });
  }
};
// Whether two nodes are joined, by edges other than one and by no way through a node.
const joined = (graph, from, to, withoutEdge, withoutNode) => {
  if (from === to) {
    return true;
  }
  let queue = [from];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head++;
    for (const [edge, neighbor] of ways(graph, current)) {
      if (edge === withoutEdge || neighbor === withoutNode || queue.includes(neighbor)) {
        continue;
      }
      if (neighbor === to) {
        return true;
      }
      queue = [...queue, neighbor];
    }
  }
  return false;
};
export const bridges = (graph) => {
  undirectedOnly(graph);
  return edgesOf(graph)
    .filter(
      ([index, edge]) =>
        edge.source !== edge.target && !joined(graph, edge.source, edge.target, index, undefined),
    )
    .map(([index]) => index);
};
export const articulationPoints = (graph) => {
  undirectedOnly(graph);
  return idsOf(graph).filter((node) => {
    const next = firsts(beside(graph, node, "outgoing")).filter((neighbor) => neighbor !== node);
    return next.some((neighbor) => !joined(graph, next[0], neighbor, undefined, node));
  });
};
// The parts of a graph no one node cuts: two edges are of one part where they meet at a
// node and their other ends are joined without it. Each part is the nodes its edges
// touch, and a node with an edge to itself is a part of its own.
export const biconnectedComponents = (graph) => {
  undirectedOnly(graph);
  const real = edgesOf(graph).filter(([, edge]) => edge.source !== edge.target);
  let parts = real.map(([index]) => [index]);
  const partOf = (held, index) => held.filter((part) => part.includes(index))[0];
  for (const [first, a] of real) {
    for (const [second, b] of real) {
      if (first >= second) {
        continue;
      }
      const together = [
        [a.source, a.target, b.source, b.target],
        [a.source, a.target, b.target, b.source],
        [a.target, a.source, b.source, b.target],
        [a.target, a.source, b.target, b.source],
      ].some(([at, one, also, other]) => at === also && joined(graph, one, other, undefined, at));
      if (together) {
        const from = partOf(parts, first);
        const to = partOf(parts, second);
        if (from[0] !== to[0]) {
          parts = [
            ...parts.filter((part) => part[0] !== from[0] && part[0] !== to[0]),
            [...from, ...to],
          ];
        }
      }
    }
  }
  const ascending = (items) => Internal.sort(items, (left, right) => left - right);
  const components = [
    ...parts.map((part) =>
      ascending(
        firsts(part.flatMap((index) => [edgeAt(graph, index).source, edgeAt(graph, index).target])),
      ),
    ),
    ...idsOf(graph)
      .filter((node) =>
        edgesOf(graph).some(([, edge]) => edge.source === node && edge.target === node),
      )
      .map((node) => [node]),
  ];
  return Internal.sort(components, (left, right) => {
    const length = Math.min(left.length, right.length);
    for (let i = 0; i < length; i++) {
      if (left[i] !== right[i]) {
        return left[i] - right[i];
      }
    }
    return left.length - right.length;
  });
};

// Every way from one node to another that goes through no node twice, in the order a walk
// along the edges finds them.
const pathEnumerationLimit = (limit) => {
  const value = limit ?? Infinity;
  if (value !== Infinity && (!Internal.isInteger(value) || value < 0)) {
    throw graphError({
      message: "Path enumeration limit must be a non-negative integer or Infinity",
    });
  }
  return value;
};
const firstOf = (items, limit) => (limit === Infinity ? items : items.slice(0, limit));
const lazily = (items) => Internal.make("Iterable", { $iterate: items });
const pathsFrom = (graph, node, target, path, edges, costs) => {
  if (node === target) {
    return [{ path, edges, distance: edges.length, costs }];
  }
  let out = [];
  for (const [edge, neighbor] of ways(graph, node)) {
    if (path.includes(neighbor)) {
      continue;
    }
    out = [
      ...out,
      ...pathsFrom(
        graph,
        neighbor,
        target,
        [...path, neighbor],
        [...edges, edge],
        [...costs, edgeAt(graph, edge).data],
      ),
    ];
  }
  return out;
};
export const simplePaths = dual(2, (graph, config) => {
  if (!holds(graph, config.source)) {
    throw missingNode(config.source);
  }
  if (!holds(graph, config.target)) {
    throw missingNode(config.target);
  }
  const limit = pathEnumerationLimit(config.limit);
  if (limit === 0) {
    return lazily([]);
  }
  return lazily(
    firstOf(pathsFrom(graph, config.source, config.target, [config.source], [], []), limit),
  );
});
// Every cheapest way from one node to another: each node keeps every edge it was reached
// as cheaply by, in the order they were found, and the ways are read back from the end.
const backFrom = (graph, node, source, previous, path, edges) => {
  if (node === source) {
    return [{ path, edges }];
  }
  let out = [];
  for (const [before, edge] of got(previous, node, [])) {
    if (path.includes(before)) {
      continue;
    }
    out = [
      ...out,
      ...backFrom(graph, before, source, previous, [before, ...path], [edge, ...edges]),
    ];
  }
  return out;
};
export const allShortestPaths = dual(2, (graph, config) => {
  if (!holds(graph, config.source)) {
    throw missingNode(config.source);
  }
  if (!holds(graph, config.target)) {
    throw missingNode(config.target);
  }
  const limit = pathEnumerationLimit(config.limit);
  const weights = edgesOf(graph).map(([index, edge]) => {
    const weight = config.cost(edge.data);
    if (weight !== weight || weight < 0) {
      throw graphError({ message: "All shortest paths requires non-negative edge weights" });
    }
    return [index, weight];
  });
  if (limit === 0) {
    return lazily([]);
  }
  let distances = [[config.source, 0]];
  let previous = [];
  let waiting = [[config.source, 0, 0]];
  let sequence = 1;
  while (waiting.length > 0) {
    let next = waiting[0];
    for (const entry of waiting) {
      if (entry[1] < next[1] || (entry[1] === next[1] && entry[2] < next[2])) {
        next = entry;
      }
    }
    const taken = next[2];
    const currentNode = next[0];
    const currentDistance = next[1];
    waiting = waiting.filter((entry) => entry[2] !== taken);
    if (currentDistance !== got(distances, currentNode, Infinity)) {
      continue;
    }
    for (const [edge, neighbor] of ways(graph, currentNode)) {
      const weight = got(weights, edge, 0);
      const nextDistance = currentDistance + weight;
      if (weight !== Infinity && !Internal.isFinite(nextDistance)) {
        throw graphError({
          message: "All shortest paths distance calculation exceeded the finite number range",
        });
      }
      const known = got(distances, neighbor, Infinity);
      if (nextDistance < known) {
        distances = put(distances, neighbor, nextDistance);
        previous = put(previous, neighbor, [[currentNode, edge]]);
        waiting = [...waiting, [neighbor, nextDistance, sequence]];
        sequence++;
      } else if (nextDistance === known && nextDistance !== Infinity) {
        previous = put(previous, neighbor, [...got(previous, neighbor, []), [currentNode, edge]]);
      }
    }
  }
  const distance = got(distances, config.target, Infinity);
  if (distance === Infinity) {
    return lazily([]);
  }
  if (config.source === config.target) {
    return lazily([{ path: [config.source], edges: [], distance: 0, costs: [] }]);
  }
  return lazily(
    firstOf(
      backFrom(graph, config.target, config.source, previous, [config.target], []),
      limit,
    ).map((way) => ({
      path: way.path,
      edges: way.edges,
      distance,
      costs: way.edges.map((edge) => edgeAt(graph, edge).data),
    })),
  );
});
// A graph with the edges left out that another way already makes: of two edges between
// the same nodes the first is kept, where no longer way leads from one to the other.
export const transitiveReduction = (graph) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot transitively reduce undirected graph" });
  }
  if (!isAcyclic(graph)) {
    throw graphError({ message: "Cannot transitively reduce cyclic graph" });
  }
  const roundabout = (source, target) => {
    let queue = [source];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head];
      head++;
      for (const [, next] of ways(graph, current)) {
        if (current === source && next === target) {
          continue;
        }
        if (next === target) {
          return true;
        }
        if (!queue.includes(next)) {
          queue = [...queue, next];
        }
      }
    }
    return false;
  };
  let seen = [];
  let retained = [];
  for (const [index, edge] of edgesOf(graph)) {
    if (seen.some(([source, target]) => source === edge.source && target === edge.target)) {
      continue;
    }
    seen = [...seen, [edge.source, edge.target]];
    if (!roundabout(edge.source, edge.target)) {
      retained = [...retained, index];
    }
  }
  return wrap(
    "directed",
    nodesOf(graph),
    edgesOf(graph).filter(([index]) => retained.includes(index)),
  );
};

// Graphs put together. The library keeps what it has met in maps that are read back in
// the order a key was first put in, and that is the order kept here: a list of pairs,
// where a key met again takes the place of the first one like it.
const simpleKey = (u) => typeof u !== "object" && typeof u !== "function";
const sameKey = (a, b) =>
  simpleKey(a)
    ? simpleKey(b) && (a === b || (a !== a && b !== b))
    : !simpleKey(b) && Equal.equals(a, b);
const hasBy = (same, held, key) => held.some((pair) => same(pair[0], key));
const getBy = (same, held, key) => {
  const found = held.filter((pair) => same(pair[0], key));
  return found.length === 0 ? undefined : found[0][1];
};
const setBy = (same, held, key, value) =>
  hasBy(same, held, key)
    ? held.map((pair) => (same(pair[0], key) ? [pair[0], value] : pair))
    : [...held, [key, value]];
// An edge is known by its ends and what it holds: of a graph with no direction, by its
// ends either way round.
const sameEdge = (type) => (a, b) =>
  sameKey(a[2], b[2]) &&
  ((sameKey(a[0], b[0]) && sameKey(a[1], b[1])) ||
    (type === "undirected" && sameKey(a[0], b[1]) && sameKey(a[1], b[0])));
const nodeMapsOf = (graph, identity) => {
  let byIdentity = [];
  let byIndex = [];
  for (const [index, data] of nodesOf(graph)) {
    const known = identity(data);
    byIdentity = setBy(sameKey, byIdentity, known, data);
    byIndex = [...byIndex, [index, known]];
  }
  return { byIdentity, byIndex };
};
const edgeIdentityOf = (maps, edge, identity) => [
  got(maps.byIndex, edge.source, undefined),
  got(maps.byIndex, edge.target, undefined),
  identity(edge.data),
];
const edgeMapOf = (graph, maps, identity) => {
  let held = [];
  for (const [, edge] of edgesOf(graph)) {
    held = setBy(sameEdge(graph.type), held, edgeIdentityOf(maps, edge, identity), edge.data);
  }
  return held;
};
// The graph of some nodes and edges known this way: an edge with an end that is no node
// of it is left out.
const byIdentity = (type, nodes, edges) => {
  const at = (key) => {
    const place = nodes.findIndex((pair) => sameKey(pair[0], key));
    return place === -1 ? undefined : place;
  };
  return built(
    type,
    nodes.map((pair) => pair[1]),
    edges
      .map(([known, data]) => [at(known[0]), at(known[1]), data])
      .filter(([source, target]) => source !== undefined && target !== undefined),
  );
};
const identities = (options) => [
  orElse(
    options === undefined || options === null ? undefined : options.nodeIdentity,
    (node) => node,
  ),
  orElse(
    options === undefined || options === null ? undefined : options.edgeIdentity,
    (edge) => edge,
  ),
];
export const compose = dual(
  (args) => isGraph(args[0]) && isGraph(args[1]),
  (self, that, options) => {
    sameKind(self, that);
    const [nodeIdentity, edgeIdentity] = identities(options);
    const selfMaps = nodeMapsOf(self, nodeIdentity);
    const thatMaps = nodeMapsOf(that, nodeIdentity);
    let nodes = [];
    let edges = edgeMapOf(self, selfMaps, edgeIdentity);
    for (const [known, data] of [...selfMaps.byIdentity, ...thatMaps.byIdentity]) {
      nodes = setBy(sameKey, nodes, known, data);
    }
    for (const [known, data] of edgeMapOf(that, thatMaps, edgeIdentity)) {
      edges = setBy(sameEdge(self.type), edges, known, data);
    }
    return byIdentity(self.type, nodes, edges);
  },
);
export const intersection = dual(
  (args) => isGraph(args[0]) && isGraph(args[1]),
  (self, that, options) => {
    sameKind(self, that);
    const [nodeIdentity, edgeIdentity] = identities(options);
    const selfMaps = nodeMapsOf(self, nodeIdentity);
    const thatMaps = nodeMapsOf(that, nodeIdentity);
    const same = sameEdge(self.type);
    const nodes = selfMaps.byIdentity.filter((pair) =>
      hasBy(sameKey, thatMaps.byIdentity, pair[0]),
    );
    const selfEdges = edgeMapOf(self, selfMaps, edgeIdentity);
    let thatEdges = [];
    for (const [, edge] of edgesOf(that)) {
      const known = edgeIdentityOf(thatMaps, edge, edgeIdentity);
      if (hasBy(sameKey, nodes, known[0]) && hasBy(sameKey, nodes, known[1])) {
        thatEdges = setBy(same, thatEdges, known, edge.data);
      }
    }
    return byIdentity(
      self.type,
      nodes,
      thatEdges.filter((pair) => hasBy(same, selfEdges, pair[0])),
    );
  },
);
export const difference = dual(
  (args) => isGraph(args[0]) && isGraph(args[1]),
  (self, that, options) => {
    sameKind(self, that);
    const [nodeIdentity, edgeIdentity] = identities(options);
    const selfMaps = nodeMapsOf(self, nodeIdentity);
    const thatMaps = nodeMapsOf(that, nodeIdentity);
    const thatEdges = edgeMapOf(that, thatMaps, edgeIdentity);
    return byIdentity(
      self.type,
      selfMaps.byIdentity,
      edgesOf(self)
        .map(([, edge]) => [edgeIdentityOf(selfMaps, edge, edgeIdentity), edge.data])
        .filter((pair) => !hasBy(sameEdge(self.type), thatEdges, pair[0])),
    );
  },
);
export const symmetricDifference = dual(
  (args) => isGraph(args[0]) && isGraph(args[1]),
  (self, that, options) => {
    sameKind(self, that);
    const [nodeIdentity, edgeIdentity] = identities(options);
    const selfMaps = nodeMapsOf(self, nodeIdentity);
    const thatMaps = nodeMapsOf(that, nodeIdentity);
    const same = sameEdge(self.type);
    let nodes = [];
    for (const [known, data] of [...selfMaps.byIdentity, ...thatMaps.byIdentity]) {
      nodes = setBy(sameKey, nodes, known, data);
    }
    const selfEdges = edgeMapOf(self, selfMaps, edgeIdentity);
    const thatEdges = edgeMapOf(that, thatMaps, edgeIdentity);
    return byIdentity(self.type, nodes, [
      ...selfEdges.filter((pair) => !hasBy(same, thatEdges, pair[0])),
      ...thatEdges.filter((pair) => !hasBy(same, selfEdges, pair[0])),
    ]);
  },
);
// The most pairs of nodes joined by an edge, no node in two of them, of a graph whose
// nodes fall on two sides: found the library's way, so that of two as large the one
// given is the library's.
export const maximumBipartiteMatching = (graph) => {
  if (graph.type === "directed") {
    throw graphError({ message: "Cannot find bipartite matching of directed graph" });
  }
  const ids = idsOf(graph);
  let sides = [];
  for (const start of ids) {
    if (got(sides, start, -1) !== -1) {
      continue;
    }
    sides = [...sides, [start, 0]];
    let queue = [start];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head];
      head++;
      const side = got(sides, current, -1);
      for (const neighbor of beside(graph, current, "outgoing")) {
        const other = got(sides, neighbor, -1);
        if (other === -1) {
          sides = [...sides, [neighbor, side === 0 ? 1 : 0]];
          queue = [...queue, neighbor];
        } else if (other === side) {
          throw graphError({ message: "Cannot find bipartite matching of non-bipartite graph" });
        }
      }
    }
  }
  let arcs = [];
  for (const [index, edge] of edgesOf(graph)) {
    const left = got(sides, edge.source, -1) === 0 ? edge.source : edge.target;
    const right = got(sides, edge.source, -1) === 0 ? edge.target : edge.source;
    const known = got(arcs, left, []);
    if (!known.some((arc) => arc[0] === right)) {
      arcs = put(arcs, left, [...known, [right, index]]);
    }
  }
  const unmatched = -1;
  const infinity = 0x7fffffff;
  let matchLeft = [];
  let matchRight = [];
  let matchEdge = [];
  let going = true;
  while (going) {
    let distance = [];
    let queue = [];
    let shortest = infinity;
    for (const left of ids) {
      if (got(sides, left, -1) !== 0) {
        continue;
      }
      if (got(matchLeft, left, unmatched) === unmatched) {
        distance = put(distance, left, 0);
        queue = [...queue, left];
      } else {
        distance = put(distance, left, infinity);
      }
    }
    let head = 0;
    while (head < queue.length) {
      const left = queue[head];
      head++;
      if (got(distance, left, infinity) >= shortest) {
        continue;
      }
      for (const [right] of got(arcs, left, [])) {
        const next = got(matchRight, right, unmatched);
        if (next === unmatched) {
          shortest = got(distance, left, infinity) + 1;
        } else if (got(distance, next, infinity) === infinity) {
          distance = put(distance, next, got(distance, left, infinity) + 1);
          queue = [...queue, next];
        }
      }
    }
    if (shortest === infinity) {
      going = false;
      continue;
    }
    for (const start of ids) {
      if (got(sides, start, -1) !== 0 || got(matchLeft, start, unmatched) !== unmatched) {
        continue;
      }
      let stack = [[start, 0, unmatched, unmatched]];
      while (stack.length > 0) {
        const frame = stack[stack.length - 1];
        const left = frame[0];
        const list = got(arcs, left, []);
        if (frame[1] >= list.length) {
          distance = put(distance, left, infinity);
          stack = stack.slice(0, -1);
          continue;
        }
        const right = list[frame[1]][0];
        const edge = list[frame[1]][1];
        stack = [...stack.slice(0, -1), [left, frame[1] + 1, frame[2], frame[3]]];
        const next = got(matchRight, right, unmatched);
        if (next === unmatched && got(distance, left, infinity) + 1 === shortest) {
          matchLeft = put(matchLeft, left, right);
          matchRight = put(matchRight, right, left);
          matchEdge = put(matchEdge, left, edge);
          let at = stack.length - 1;
          while (at > 0) {
            const child = stack[at];
            const parent = stack[at - 1];
            matchLeft = put(matchLeft, parent[0], child[2]);
            matchRight = put(matchRight, child[2], parent[0]);
            matchEdge = put(matchEdge, parent[0], child[3]);
            at--;
          }
          stack = [];
          continue;
        }
        if (next === unmatched) {
          continue;
        }
        if (got(distance, next, infinity) === got(distance, left, infinity) + 1) {
          stack = [...stack, [next, 0, right, edge]];
        }
      }
    }
  }
  return ids
    .filter((left) => got(matchLeft, left, unmatched) !== unmatched)
    .map((left) => ({
      left,
      right: got(matchLeft, left, unmatched),
      edge: got(matchEdge, left, unmatched),
    }));
};
// The fewest edges, by what each can carry, that part one node from another: found by
// sending as much as will go from the one to the other, a shortest way at a time.
export const minimumCut = dual(2, (graph, config) => {
  if (graph.type === "undirected") {
    throw graphError({ message: "Cannot compute flow of undirected graph" });
  }
  if (!holds(graph, config.source)) {
    throw missingNode(config.source);
  }
  if (!holds(graph, config.target)) {
    throw missingNode(config.target);
  }
  if (config.source === config.target) {
    throw graphError({ message: "Flow source and target must be different nodes" });
  }
  // Each edge is two arcs, one after the other: the edge, and the way back along it.
  let arcs = [];
  let adjacency = [];
  for (const [index, edge] of edgesOf(graph)) {
    const capacity = config.capacity(edge.data);
    if (!Internal.isFinite(capacity) || capacity < 0) {
      throw graphError({ message: `Edge ${index} capacity must be a finite non-negative number` });
    }
    if (edge.source === edge.target) {
      continue;
    }
    const place = arcs.length;
    adjacency = put(adjacency, edge.source, [...got(adjacency, edge.source, []), place]);
    adjacency = put(adjacency, edge.target, [...got(adjacency, edge.target, []), place + 1]);
    arcs = [...arcs, [edge.source, edge.target, capacity, 0], [edge.target, edge.source, 0, 0]];
  }
  let value = 0;
  let going = true;
  while (going) {
    let parent = [];
    let visited = [config.source];
    let queue = [config.source];
    let head = 0;
    while (head < queue.length && !visited.includes(config.target)) {
      const node = queue[head];
      head++;
      let found = false;
      for (const arcIndex of got(adjacency, node, [])) {
        const arc = arcs[arcIndex];
        if (!found && arc[2] - arc[3] > 0 && !visited.includes(arc[1])) {
          visited = [...visited, arc[1]];
          parent = put(parent, arc[1], arcIndex);
          queue = [...queue, arc[1]];
          if (arc[1] === config.target) {
            found = true;
          }
        }
      }
    }
    if (!visited.includes(config.target)) {
      going = false;
      continue;
    }
    let amount = Infinity;
    let node = config.target;
    let way = [];
    while (node !== config.source) {
      const arcIndex = got(parent, node, -1);
      const arc = arcs[arcIndex];
      const room = arc[2] - arc[3];
      amount = amount < room ? amount : room;
      way = [...way, arcIndex];
      node = arc[0];
    }
    if (!Internal.isFinite(value + amount)) {
      throw graphError({ message: "Maximum flow exceeds the finite number range" });
    }
    const sent = amount;
    for (const arcIndex of way) {
      const back = arcIndex % 2 === 0 ? arcIndex + 1 : arcIndex - 1;
      arcs = arcs.map((arc, at) =>
        at === arcIndex
          ? [arc[0], arc[1], arc[2], arc[3] + sent]
          : at === back
            ? [arc[0], arc[1], arc[2], arc[3] - sent]
            : arc,
      );
    }
    value = value + amount;
  }
  let visited = [config.source];
  let head = 0;
  while (head < visited.length) {
    const node = visited[head];
    head++;
    for (const arcIndex of got(adjacency, node, [])) {
      const arc = arcs[arcIndex];
      if (arc[2] - arc[3] > 0 && !visited.includes(arc[1])) {
        visited = [...visited, arc[1]];
      }
    }
  }
  const reached = visited;
  const ids = idsOf(graph);
  return {
    value,
    edges: edgesOf(graph)
      .filter(
        ([, edge]) =>
          edge.source !== edge.target &&
          reached.includes(edge.source) &&
          !reached.includes(edge.target),
      )
      .map(([index]) => index),
    source: ids.filter((id) => reached.includes(id)),
    target: ids.filter((id) => !reached.includes(id)),
  };
});

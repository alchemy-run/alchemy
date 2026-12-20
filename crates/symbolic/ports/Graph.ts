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

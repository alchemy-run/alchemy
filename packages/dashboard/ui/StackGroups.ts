// The tree of the stack list. `/` in a stack name is a path separator: the stacks that share their
// first part form a group, and in it the stacks that share their second part form a group.

/** A row of the tree. `label` is the part of the name that the rows above it do not show. */
export type StackNode =
  | { kind: "stack"; stack: string; label: string }
  | { kind: "group"; key: string; label: string; children: readonly StackNode[] };

const beforeSlash = (path: string) => {
  const slash = path.indexOf("/");
  return slash === -1 ? null : path.slice(0, slash);
};

type Cluster = { kind: "one"; stack: string } | { kind: "shared"; part: string; stacks: string[] };

/** The stacks in order, with the stacks that share a part, two or more, in the place of the first. */
function clusters(stacks: readonly string[], partOf: (stack: string) => string | null) {
  const members = new Map<string, string[]>();
  for (const stack of stacks) {
    const part = partOf(stack);
    if (part !== null) {
      const list = members.get(part);
      if (list === undefined) {
        members.set(part, [stack]);
      } else {
        list.push(stack);
      }
    }
  }
  const result: Cluster[] = [];
  for (const stack of stacks) {
    const part = partOf(stack);
    const shared = part === null ? undefined : members.get(part);
    if (part === null || shared === undefined || shared.length < 2) {
      result.push({ kind: "one", stack });
    } else if (shared[0] === stack) {
      result.push({ kind: "shared", part, stacks: shared });
    }
  }
  return result;
}

function firstLevel(first: string, stacks: readonly string[]): StackNode {
  const rest = (stack: string) => stack.slice(first.length + 1);
  const children = clusters(stacks, (stack) => beforeSlash(rest(stack)) ?? rest(stack)).map(
    (cluster): StackNode => {
      if (cluster.kind === "one") {
        return { kind: "stack", stack: cluster.stack, label: rest(cluster.stack) };
      }
      const key = `${first}/${cluster.part}`;
      return {
        kind: "group",
        key,
        label: cluster.part,
        children: cluster.stacks.map((stack) => ({
          kind: "stack",
          stack,
          label: stack === key ? cluster.part : stack.slice(key.length + 1),
        })),
      };
    },
  );
  const only = children[0];
  // A group with only a group in it is one row, as GitHub shows a folder with one folder in it.
  return children.length === 1 && only?.kind === "group"
    ? { ...only, label: only.key }
    : { kind: "group", key: first, label: first, children };
}

/**
 * The stacks in the order of the store as a tree of two levels, with a group in the place of its
 * first member. A group needs two or more stacks; its key is the path it stands for.
 */
export function stackTree(stacks: readonly string[]): StackNode[] {
  return clusters(stacks, beforeSlash).map((cluster) =>
    cluster.kind === "one"
      ? { kind: "stack", stack: cluster.stack, label: cluster.stack }
      : firstLevel(cluster.part, cluster.stacks),
  );
}

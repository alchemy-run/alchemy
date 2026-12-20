#!/usr/bin/env python3
"""Whether the tests notice when the engine is made wrong.

Takes a copy of the engine's source, and one at a time makes a small change to it that makes
it wrong: a comparison turned round, an `and` made an `or`, a `true` made `false`. Each is
built, and the tests are run on what was built. A change the tests fail on is caught. One
they pass on is a place where the engine could be wrong and nothing would say so: it is
printed, and the run fails.

    crates/symbolic/mutants.py --count 40 --seed 1 src/eval.rs src/ir.rs

The changes are picked at random from the files named, the same ones for the same seed. The
copy is what is changed and built: the source here is never written to. Needs z3.
"""

import argparse
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile

CRATE = os.path.dirname(os.path.abspath(__file__))
CRATES = os.path.dirname(CRATE)
ROOT = os.path.dirname(CRATES)

# What is put in place of what. Spaces are part of each, as rustfmt writes an operator
# between two operands: `a < b` is a comparison, and `Vec<T>` is not.
SWAPS = [
    (" == ", " != "),
    (" != ", " == "),
    (" < ", " <= "),
    (" <= ", " < "),
    (" > ", " >= "),
    (" >= ", " > "),
    (" && ", " || "),
    (" || ", " && "),
    (" + ", " - "),
    (" - ", " + "),
    ("true", "false"),
    ("false", "true"),
]

# The tests that say most of the engine for the time they take, tried first.
QUICK = [
    "test/NativeSupport.test.ts",
    "test/NativeNumbers.test.ts",
    "test/NativeLanguage.test.ts",
    "test/NativeUnproved.test.ts",
    # What a report gives to act on, done: each rule it names is declared, and proved with.
    "test/NativeFeedback.test.ts",
    "test/NativeMutants.test.ts",
    "test/NativeProofs.test.ts",
    # Rules written at random of a state every value of which is run: what is true is known.
    "test/NativeTruths.test.ts",
    # Every fixture model written a little otherwise: no rule of one was written to stand any way.
    "test/NativeVariants.test.ts",
]


def sites(path):
    """Every place in a file one of the swaps fits: the line, the column, and the swap."""
    found = []
    with open(path) as file:
        lines = file.read().split("\n")
    for at, line in enumerate(lines):
        code = line.split("//")[0]
        # What is only said, and what only a person finding out why reads, is not what is run.
        if not code.strip() or "note(" in code or "eprintln!" in code or "format!" in code:
            continue
        for old, new in SWAPS:
            pattern = r"\b" + old + r"\b" if old.isalpha() else re.escape(old)
            for match in re.finditer(pattern, code):
                found.append((at, match.start(), old, new))
    return lines, found


def run(command, cwd, env, limit):
    """Whether a command passed. One that does not end in time is neither: it says nothing."""
    try:
        done = subprocess.run(
            command, cwd=cwd, env=env, timeout=limit, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
        return done.returncode == 0
    except subprocess.TimeoutExpired:
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("files", nargs="+", help="files of the crate to change, such as src/eval.rs")
    parser.add_argument("--count", type=int, default=20, help="how many changes to try")
    parser.add_argument("--seed", type=int, default=1, help="which changes: the same for the same seed")
    parser.add_argument("--quick", action="store_true", help="run only the quick tests on each")
    given = parser.parse_args()

    work = tempfile.mkdtemp(prefix="symbolic-mutants-")
    copy = os.path.join(work, "crates")
    shutil.copytree(CRATES, copy, ignore=shutil.ignore_patterns("target", "*.profraw"))
    engine = os.path.join(copy, "target", "release", "symbolic")
    # What a changed engine keeps of the solver's answers is kept apart, and thrown away: an
    # engine made wrong could keep a wrong answer where a right one would later be read.
    env = dict(os.environ, SYMBOLIC_BINARY=engine, SYMBOLIC_CACHE=os.path.join(work, "answers"))
    domain = os.path.join(ROOT, "packages", "domain")
    tests = ["pnpm", "exec", "vitest", "run"]

    every = []
    for name in given.files:
        lines, found = sites(os.path.join(copy, "symbolic", name))
        every.extend((name, lines, site) for site in found)
    picked = random.Random(given.seed).sample(every, min(given.count, len(every)))
    print(f"{len(every)} places a change fits in {', '.join(given.files)}: trying {len(picked)}", flush=True)

    caught, unbuilt, missed, slow = 0, 0, [], []
    for name, lines, (at, column, old, new) in picked:
        path = os.path.join(copy, "symbolic", name)
        changed = list(lines)
        changed[at] = lines[at][:column] + new + lines[at][column + len(old) :]
        where = f"{name}:{at + 1}: `{old.strip()}` made `{new.strip()}` in: {lines[at].strip()}"
        try:
            with open(path, "w") as file:
                file.write("\n".join(changed))
            if not run(["cargo", "build", "--release", "--locked"], copy, os.environ, 900):
                # A change the compiler refuses is no engine to test.
                unbuilt += 1
                print(f"not built  {where}", flush=True)
                continue
            quick = run(tests + QUICK, domain, env, 1800)
            whole = None if quick is False or given.quick else run(tests, domain, env, 3600)
            if quick is False:
                caught += 1
                print(f"caught     {where}", flush=True)
            elif whole is False:
                caught += 1
                print(f"caught (by the whole suite)  {where}", flush=True)
            elif quick is None or (whole is None and not given.quick):
                # A change that makes the engine too slow to finish is not one a test failed on.
                slow.append(where)
                print(f"too slow   {where}", flush=True)
            else:
                missed.append(where)
                print(f"MISSED     {where}", flush=True)
        finally:
            with open(path, "w") as file:
                file.write("\n".join(lines))
    shutil.rmtree(work, ignore_errors=True)
    print(f"\n{caught} caught, {len(missed)} missed, {len(slow)} too slow to say, {unbuilt} not built")
    for where in slow:
        print(f"  too slow: {where}")
    for where in missed:
        print(f"  missed: {where}")
    sys.exit(1 if missed else 0)


if __name__ == "__main__":
    main()

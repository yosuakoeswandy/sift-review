#!/usr/bin/env python3
"""Print a PR diff with the LEFT (old) and RIGHT (new) line number of every line.

Usage: python3 annotate_diff.py pr.diff [path-substring]

Use the numbers printed here for `focus` and `anchors` ranges. Take line
numbers from this output, never from the working tree: the checkout may be on
a different commit than the PR head.
"""
import re
import sys

HUNK = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    want = sys.argv[2] if len(sys.argv) > 2 else None
    show, old, new, in_hunk = True, 0, 0, False
    for line in open(sys.argv[1], encoding="utf-8", errors="replace").read().split("\n"):
        if line.startswith("diff --git "):
            in_hunk = False
            path = line.split(" b/", 1)[-1]
            show = want is None or want in path
            if show:
                print(f"\n=== {path}")
            continue
        if not show:
            continue
        m = HUNK.match(line)
        if m:
            old, new, in_hunk = int(m.group(1)), int(m.group(2)), True
            print(f"{'':>5} {'':>5}  {line}")
        elif in_hunk and line[:1] == "+":
            print(f"{'':>5} R{new:<4}  {line}"); new += 1
        elif in_hunk and line[:1] == "-":
            print(f"L{old:<4} {'':>5}  {line}"); old += 1
        elif in_hunk and line[:1] == " ":
            print(f"L{old:<4} R{new:<4}  {line}"); old += 1; new += 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

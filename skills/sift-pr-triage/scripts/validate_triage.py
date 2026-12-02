#!/usr/bin/env python3
"""Validate a sift-triage.json file against the PR diff it describes.

Usage: python3 validate_triage.py sift-triage.json pr.diff

Checks the shape of the JSON, that every changed file is classified exactly
once, and that every cited line range is visible in the diff (the UI can only
draw markers on lines that appear in a hunk). If the file has a walkthrough,
also checks that every changed line is placed in exactly one slice, that
repeats and connectors are real, and that slice attention agrees with file
attention. Exits 1 and lists every problem if anything is wrong.
"""
import json
import re
import sys

TIERS = {"low", "medium", "high"}
ATTENTION = {"must-read", "worth-a-look", "skim-or-skip"}
CATEGORIES = {"logic", "data", "ui", "config", "test", "resource", "i18n", "docs", "generated", "mechanical"}
KINDS = {"product", "behavior", "data", "scope", "tradeoff", "security", "architecture"}
SIDES = {"LEFT", "RIGHT"}
ORDERINGS = {"entry-point-first", "definition-first", "fix-first", "data-first", "other"}
ATT_RANK = {"must-read": 0, "worth-a-look": 1, "skim-or-skip": 2}
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


def parse_diff(text):
    """Return {path: {"LEFT": set(old line numbers), "RIGHT": set(new line numbers)}}."""
    files, cur, old, new = {}, None, 0, 0
    old_path = None
    for line in text.split("\n"):
        if line.startswith("diff --git "):
            cur, old_path = None, None
        elif line.startswith("--- "):
            old_path = line[4:].strip()
            old_path = None if old_path == "/dev/null" else re.sub(r"^a/", "", old_path)
        elif line.startswith("+++ "):
            path = line[4:].strip()
            path = old_path if path == "/dev/null" else re.sub(r"^b/", "", path)
            cur = files.setdefault(path, {"LEFT": set(), "RIGHT": set()})
        elif line.startswith("rename to ") or line.startswith("Binary files "):
            # Renames without content changes and binary files have no hunks.
            if line.startswith("rename to "):
                cur = files.setdefault(line[len("rename to "):].strip(), {"LEFT": set(), "RIGHT": set()})
            else:
                m = re.search(r" and b/(.+) differ$", line) or re.search(r"^Binary files a/(.+) and /dev/null differ$", line)
                if m:
                    cur = files.setdefault(m.group(1), {"LEFT": set(), "RIGHT": set()})
        else:
            m = HUNK.match(line)
            if m:
                old, new = int(m.group(1)), int(m.group(3))
            elif cur is not None and line[:1] in ("+", "-", " "):
                if line[0] == "+":
                    cur["RIGHT"].add(new); new += 1
                elif line[0] == "-":
                    cur["LEFT"].add(old); old += 1
                else:
                    cur["LEFT"].add(old); cur["RIGHT"].add(new); old += 1; new += 1
    return files


def parse_diff_lines(text):
    """Return {path: {"text": {(side, line): str}, "changed": set((side, line)), "attach": {old line: new line}}}.

    "changed" holds every added line as ("RIGHT", n) and every removed line as
    ("LEFT", n). "attach" says which new-side line a LEFT line is displayed
    with: a context line maps to its own new number, a removed line to the
    next new-side line in its hunk (or the previous one if none follows). A
    RIGHT range covers the LEFT lines attached to it.
    """
    files, cur, old, new, hunk = {}, None, 0, 0, None
    old_path = None

    def close():
        if cur is None or not hunk:
            return
        rights = [(i, e[2]) for i, e in enumerate(hunk) if e[2] is not None]
        for i, (kind, o, n) in enumerate(hunk):
            if kind == "-":
                after = [n2 for (j, n2) in rights if j > i]
                before = [n2 for (j, n2) in rights if j < i]
                if after:
                    cur["attach"][o] = after[0]
                elif before:
                    cur["attach"][o] = before[-1]
            elif kind == " ":
                cur["attach"][o] = n

    for line in text.split("\n"):
        if line.startswith("diff --git "):
            close()
            cur, old_path, hunk = None, None, None
        elif line.startswith("--- ") and hunk is None:
            old_path = line[4:].strip()
            old_path = None if old_path == "/dev/null" else re.sub(r"^a/", "", old_path)
        elif line.startswith("+++ ") and hunk is None:
            path = line[4:].strip()
            path = old_path if path == "/dev/null" else re.sub(r"^b/", "", path)
            cur = files.setdefault(path, {"text": {}, "changed": set(), "attach": {}})
        else:
            m = HUNK.match(line)
            if m:
                close()
                old, new, hunk = int(m.group(1)), int(m.group(3)), []
            elif cur is not None and hunk is not None and line[:1] in ("+", "-", " "):
                if line[0] == "+":
                    cur["text"][("RIGHT", new)] = line[1:]; cur["changed"].add(("RIGHT", new)); hunk.append(("+", None, new)); new += 1
                elif line[0] == "-":
                    cur["text"][("LEFT", old)] = line[1:]; cur["changed"].add(("LEFT", old)); hunk.append(("-", old, None)); old += 1
                else:
                    cur["text"][("LEFT", old)] = line[1:]; cur["text"][("RIGHT", new)] = line[1:]; hunk.append((" ", old, new)); old += 1; new += 1
    close()
    return files


def compress(nums):
    """[1, 2, 3, 7] -> '1-3, 7'"""
    out, nums = [], sorted(nums)
    i = 0
    while i < len(nums):
        j = i
        while j + 1 < len(nums) and nums[j + 1] == nums[j] + 1:
            j += 1
        out.append(str(nums[i]) if i == j else f"{nums[i]}-{nums[j]}")
        i = j + 1
    return ", ".join(out)


def check_walkthrough(wt, diff, lines, seen, decisions, err, text, keys, line_range):
    """Validate the optional walkthrough. Returns (flow count, step count, group count)."""
    if not isinstance(wt, dict):
        err("walkthrough must be an object; leave the field out when the PR does not need one")
        return (0, 0, 0)
    keys(wt, {"ordering", "orderingNote", "flows", "supporting"}, "walkthrough")
    if wt.get("ordering") not in ORDERINGS:
        err(f"walkthrough.ordering must be one of {sorted(ORDERINGS)}")
    text(wt, "orderingNote", "walkthrough", 140)
    flows = wt.get("flows")
    if not isinstance(flows, list) or not flows:
        err("walkthrough.flows needs at least one flow; if nothing in the PR can be followed in order, leave walkthrough out")
        flows = []
    groups = wt.get("supporting")
    if not isinstance(groups, list):
        err("walkthrough.supporting must be a list (it may be empty)")
        groups = []

    ids = set()
    slices = []   # dicts: where, step, path, covered, repeat, attention, flow
    step_order = []  # step ids in display order
    step_text = {}   # step id -> list of diff line texts

    def new_id(obj, where):
        text(obj, "id", where)
        i = obj.get("id") if isinstance(obj, dict) else None
        if i in ids:
            err(f"{where}.id {i!r} is not unique within the walkthrough")
        ids.add(i)
        return i

    def do_slices(owner, where, step_id, in_flow):
        sl = owner.get("slices") if isinstance(owner, dict) else None
        if not isinstance(sl, list) or not sl:
            err(f"{where}.slices needs at least one entry")
            return
        for j, x in enumerate(sl):
            w = f"{where}.slices[{j}]"
            if not isinstance(x, dict):
                err(f"{w} must be an object")
                continue
            keys(x, {"path", "side", "startLine", "endLine", "attention", "note", "repeat"}, w)
            path = x.get("path")
            text(x, "path", w)
            if "note" in x:
                text(x, "note", w, 160)
            if in_flow:
                if x.get("attention") not in ATTENTION:
                    err(f"{w}.attention must be one of {sorted(ATTENTION)}")
            elif "attention" in x:
                err(f"{w}: supporting slices take no attention; the UI shows them all as Skim/skip")
            repeat = x.get("repeat", False)
            if repeat is not True and "repeat" in x:
                err(f"{w}.repeat may only be true; leave it out otherwise")
            if repeat and not in_flow:
                err(f"{w}: a supporting slice cannot be a repeat")
            if path not in diff:
                err(f"{w}: {path} is not a file in the diff")
                continue
            info = lines.get(path, {"text": {}, "changed": set(), "attach": {}})
            covered = set()
            has_hunks = bool(diff[path]["LEFT"] or diff[path]["RIGHT"])
            if not has_hunks:
                if any(k in x for k in ("side", "startLine", "endLine")):
                    err(f"{w}: {path} has no lines in the diff (binary or rename only); give the path alone")
            else:
                line_range(x, w, path)
                a, b, side = x.get("startLine"), x.get("endLine"), x.get("side")
                if isinstance(a, int) and isinstance(b, int) and side in SIDES and a <= b:
                    covered = {(side, n) for n in range(a, b + 1)}
                    if side == "RIGHT":
                        covered |= {("LEFT", o) for o, n in info["attach"].items() if a <= n <= b}
            slices.append({"where": w, "step": step_id, "path": path, "covered": covered, "repeat": bool(repeat),
                           "attention": x.get("attention"), "flow": in_flow, "nolines": not has_hunks})
            step_text.setdefault(step_id, []).extend(info["text"][k] for k in covered if k in info["text"])

    n_steps = 0
    for i, fl in enumerate(flows):
        where = f"walkthrough.flows[{i}]"
        if not isinstance(fl, dict):
            err(f"{where} must be an object")
            continue
        keys(fl, {"id", "title", "summary", "steps"}, where)
        new_id(fl, where)
        text(fl, "title", where, 60)
        text(fl, "summary", where, 200)
        steps = fl.get("steps")
        if not isinstance(steps, list) or not steps:
            err(f"{where}.steps needs at least one step")
            steps = []
        for k, s in enumerate(steps):
            w = f"{where}.steps[{k}]"
            if not isinstance(s, dict):
                err(f"{w} must be an object")
                continue
            keys(s, {"id", "title", "note", "layer", "from", "untested", "slices"}, w)
            sid = new_id(s, w)
            n_steps += 1
            text(s, "title", w, 110)
            text(s, "note", w, 240)
            if isinstance(s.get("title"), str) and s["title"].rstrip().endswith("?"):
                err(f"{w}.title should state what happens, not ask a question")
            if "layer" in s:
                text(s, "layer", w, 20)
            if "untested" in s:
                text(s, "untested", w, 200)
            do_slices(s, w, sid, True)
            fr = s.get("from")
            if fr is not None:
                if not isinstance(fr, dict):
                    err(f"{w}.from must be an object")
                else:
                    keys(fr, {"step", "text", "symbol"}, f"{w}.from")
                    text(fr, "text", f"{w}.from", 80)
                    text(fr, "symbol", f"{w}.from", 60)
                    src, sym = fr.get("step"), fr.get("symbol")
                    if src not in step_order:
                        err(f"{w}.from.step {src!r} must be the id of an earlier step")
                    elif isinstance(sym, str) and sym.strip():
                        if not re.fullmatch(r"[A-Za-z_$][\w$.:-]*", sym):
                            err(f"{w}.from.symbol {sym!r} must be a single identifier as written in the code, without spaces or parentheses")
                        else:
                            pat = re.compile(r"(?<![\w$])" + re.escape(sym) + r"(?![\w$])")
                            for which, tid in (("this step", sid), (f"step {src!r}", src)):
                                if not any(pat.search(t) for t in step_text.get(tid, [])):
                                    err(f"{w}.from.symbol {sym!r} does not appear in the slices of {which}; "
                                        "name a symbol both steps contain, point at the step that really leads here, or drop the connector")
            step_order.append(sid)
    for i, g in enumerate(groups):
        where = f"walkthrough.supporting[{i}]"
        if not isinstance(g, dict):
            err(f"{where} must be an object")
            continue
        keys(g, {"id", "title", "note", "slices"}, where)
        gid = new_id(g, where)
        text(g, "title", where, 60)
        text(g, "note", where, 240)
        do_slices(g, where, gid, False)

    # Each changed line sits in exactly one non-repeat slice.
    owner = {}  # (path, side, line) -> slice
    for sl in slices:
        if sl["repeat"]:
            continue
        clash = None
        for key in sorted(sl["covered"]):
            other = owner.get((sl["path"],) + key)
            if other is not None and clash is None:
                clash = (key, other)
            owner[(sl["path"],) + key] = sl
        if clash:
            (side, n), other = clash
            err(f"{sl['where']} overlaps {other['where']} at {side} line {n} of {sl['path']}; "
                "a line belongs to one slice, and a second showing of it is a slice with repeat: true")
    for path in diff:
        info = lines.get(path, {"changed": set()})
        missing = {"LEFT": [], "RIGHT": []}
        for (side, n) in info["changed"]:
            if (path, side, n) not in owner:
                missing[side].append(n)
        for side in ("RIGHT", "LEFT"):
            if missing[side]:
                err(f"walkthrough: {side} line(s) {compress(missing[side])} of {path} are changed but not in any slice; "
                    "place them in a step or a supporting group")
        if not info["changed"] and not any(sl["path"] == path for sl in slices):
            err(f"walkthrough: {path} has no slice; a file without diff lines still needs one slice naming its path")

    # A repeat re-shows part of one slice that belongs to a different step.
    for sl in slices:
        if not sl["repeat"] or not sl["covered"]:
            continue
        homes = {id(owner[(sl["path"],) + k]): owner[(sl["path"],) + k] for k in sl["covered"] if (sl["path"],) + k in owner}
        loose = [k for k in sl["covered"] if (sl["path"],) + k not in owner]
        if loose or len(homes) != 1:
            err(f"{sl['where']}: a repeat must lie inside a single non-repeat slice")
        elif next(iter(homes.values()))["step"] == sl["step"]:
            err(f"{sl['where']}: repeats lines already shown in the same step; a repeat belongs to a different step than the slice it comes from")

    # File attention is the highest attention of the file's slices in flows.
    best = {}
    for sl in slices:
        if sl["flow"] and not sl["repeat"] and sl["attention"] in ATT_RANK:
            r = ATT_RANK[sl["attention"]]
            best[sl["path"]] = min(best.get(sl["path"], 3), r)
    names = {v: k for k, v in ATT_RANK.items()}
    for path, f in seen.items():
        att = f.get("attention") if isinstance(f, dict) else None
        if att not in ATT_RANK or path not in diff or not any(sl["path"] == path for sl in slices):
            continue
        want = names.get(best.get(path, 3), "skim-or-skip")
        if att != want:
            why = f"its slices in flows go up to {want!r}" if path in best else "all of its slices are in supporting groups"
            err(f"files: {path} is {att!r} but {why}; a file takes the highest attention of its slices")

    # Every decision anchor is visible inside a step, so its card has somewhere to appear.
    for i, d in enumerate(decisions):
        for j, a in enumerate((d.get("anchors") or []) if isinstance(d, dict) else []):
            p, side, lo, hi = a.get("path"), a.get("side"), a.get("startLine"), a.get("endLine")
            if p not in diff or side not in SIDES or not isinstance(lo, int) or not isinstance(hi, int) or lo > hi:
                continue
            want_lines = {(side, n) for n in range(lo, hi + 1)}
            if not any(sl["flow"] and sl["path"] == p and want_lines <= sl["covered"] for sl in slices):
                err(f"decisions[{i}].anchors[{j}]: {side} lines {lo}-{hi} of {p} are not inside a single slice of a step; "
                    "widen a slice or add a repeat slice in the step this decision belongs to")
    return (len(flows), n_steps, len(groups))


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    errors = []
    err = errors.append
    try:
        data = json.load(open(sys.argv[1], encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        print(f"Cannot read {sys.argv[1]} as JSON: {e}")
        return 1
    diff_text = open(sys.argv[2], encoding="utf-8", errors="replace").read()
    diff = parse_diff(diff_text)

    def text(obj, key, where, max_len=None):
        v = obj.get(key) if isinstance(obj, dict) else None
        if not isinstance(v, str) or not v.strip():
            err(f"{where}.{key} must be a non-empty string")
        elif max_len and len(v) > max_len:
            err(f"{where}.{key} is {len(v)} characters; keep it under {max_len}")

    def line_range(r, where, path):
        side = r.get("side")
        if side not in SIDES:
            err(f"{where}.side must be LEFT or RIGHT")
            return
        a, b = r.get("startLine"), r.get("endLine")
        if not isinstance(a, int) or not isinstance(b, int) or a < 1 or b < a:
            err(f"{where} needs integer startLine <= endLine (got {a!r}..{b!r})")
            return
        if path not in diff:
            return  # reported separately
        missing = [n for n in range(a, b + 1) if n not in diff[path][side]]
        if missing:
            shown = ", ".join(map(str, missing[:6])) + ("..." if len(missing) > 6 else "")
            err(f"{where}: {side} line(s) {shown} of {path} are not in the diff; anchor only lines shown in a hunk")

    def keys(obj, allowed, where):
        if isinstance(obj, dict):
            for k in obj:
                if k not in allowed:
                    err(f"{where}: unknown field {k!r}")

    keys(data, {"schemaVersion", "pr", "risk", "files", "decisions", "walkthrough"}, "top level")
    keys(data.get("pr"), {"repo", "number", "title", "headSha", "baseRef"}, "pr")
    keys(data.get("risk"), {"tier", "headline", "reasons", "sensitiveAreas"}, "risk")
    for i, r in enumerate((data.get("risk") or {}).get("reasons") or []):
        keys(r, {"text", "direction", "paths"}, f"risk.reasons[{i}]")
    for i, f in enumerate(data.get("files") or []):
        keys(f, {"path", "attention", "category", "reason", "focus"}, f"files[{i}]")
        for j, r in enumerate(f.get("focus") or [] if isinstance(f, dict) else []):
            keys(r, {"side", "startLine", "endLine", "note"}, f"files[{i}].focus[{j}]")
    for i, d in enumerate(data.get("decisions") or []):
        keys(d, {"id", "title", "detail", "kind", "impact", "source", "askOf", "status", "anchors"}, f"decisions[{i}]")
        for j, a in enumerate(d.get("anchors") or [] if isinstance(d, dict) else []):
            keys(a, {"path", "side", "startLine", "endLine"}, f"decisions[{i}].anchors[{j}]")

    if data.get("schemaVersion") != 1:
        err("schemaVersion must be 1")

    pr = data.get("pr") or {}
    for k in ("repo", "title", "headSha", "baseRef"):
        text(pr, k, "pr")
    if not isinstance(pr.get("number"), int):
        err("pr.number must be an integer")

    risk = data.get("risk") or {}
    if risk.get("tier") not in TIERS:
        err(f"risk.tier must be one of {sorted(TIERS)}")
    text(risk, "headline", "risk", 110)
    reasons = risk.get("reasons")
    if not isinstance(reasons, list) or not 2 <= len(reasons) <= 5:
        err("risk.reasons must have 2 to 5 entries")
    for i, r in enumerate(reasons or []):
        text(r, "text", f"risk.reasons[{i}]")
        if r.get("direction") not in {"raises", "lowers"}:
            err(f"risk.reasons[{i}].direction must be 'raises' or 'lowers'")
        for p in r.get("paths", []) or []:
            if p not in diff:
                err(f"risk.reasons[{i}].paths: {p} is not a file in the diff")
    if not isinstance(risk.get("sensitiveAreas"), list):
        err("risk.sensitiveAreas must be a list (it may be empty)")

    files = data.get("files")
    if not isinstance(files, list):
        err("files must be a list")
        files = []
    seen = {}
    for i, f in enumerate(files):
        where = f"files[{i}]"
        path = f.get("path")
        text(f, "path", where)
        text(f, "reason", where, 240)
        if path in seen:
            err(f"{where}: {path} is listed more than once")
        seen[path] = f
        if path not in diff:
            err(f"{where}: {path} is not a file in the diff")
        if f.get("attention") not in ATTENTION:
            err(f"{where}.attention must be one of {sorted(ATTENTION)}")
        if f.get("category") not in CATEGORIES:
            err(f"{where}.category must be one of {sorted(CATEGORIES)}")
        for j, r in enumerate(f.get("focus", []) or []):
            text(r, "note", f"{where}.focus[{j}]", 120)
            line_range(r, f"{where}.focus[{j}]", path)
    for path in diff:
        if path not in seen:
            err(f"files: {path} is in the diff but has no entry")

    decisions = data.get("decisions")
    if not isinstance(decisions, list):
        err("decisions must be a list (it may be empty)")
        decisions = []
    ids = set()
    rank = {"high": 0, "medium": 1, "low": 2}
    last_rank = 0
    claimed = {}  # (path, side, line) -> decision id that anchors it
    for i, d in enumerate(decisions):
        where = f"decisions[{i}]"
        text(d, "id", where)
        text(d, "title", where, 160)
        text(d, "detail", where, 400)
        if d.get("id") in ids:
            err(f"{where}.id {d.get('id')!r} is not unique")
        ids.add(d.get("id"))
        if d.get("impact") not in rank:
            err(f"{where}.impact must be 'high', 'medium' or 'low'")
        else:
            if rank[d["impact"]] < last_rank:
                err(f"{where}: decisions must be ordered by impact, high first; this '{d['impact']}' one follows a lower one")
            last_rank = max(last_rank, rank[d["impact"]])
        if d.get("kind") not in KINDS:
            err(f"{where}.kind must be one of {sorted(KINDS)}")
        if d.get("source") not in {"description", "code"}:
            err(f"{where}.source must be 'description' or 'code'")
        if d.get("askOf") not in {"reviewer", "author"}:
            err(f"{where}.askOf must be 'reviewer' or 'author'")
        if (d.get("source"), d.get("askOf")) in {("description", "author"), ("code", "reviewer")}:
            err(f"{where}: source 'description' pairs with askOf 'reviewer', and 'code' with 'author'")
        if d.get("status") != "open":
            err(f"{where}.status must be 'open'")
        if isinstance(d.get("title"), str) and d["title"].rstrip().endswith("?"):
            err(f"{where}.title should state what the PR does, not ask a question")
        anchors = d.get("anchors")
        if not isinstance(anchors, list) or not anchors:
            err(f"{where}.anchors needs at least one entry")
        spans = {}
        for j, a in enumerate(anchors or []):
            p = a.get("path")
            lo, hi, side = a.get("startLine"), a.get("endLine"), a.get("side")
            if isinstance(lo, int) and isinstance(hi, int) and lo <= hi:
                for (olo, ohi, oj) in spans.get((p, side), []):
                    if lo <= ohi + 5 and olo <= hi + 5:
                        err(f"{where}.anchors[{j}] is within 5 lines of anchors[{oj}] in {p}; merge them into one range")
                spans.setdefault((p, side), []).append((lo, hi, j))
                for n in range(lo, hi + 1):
                    other = claimed.get((p, side, n))
                    if other is not None and other != d.get("id"):
                        err(f"{where}.anchors[{j}]: {side} line {n} of {p} is already anchored by decision {other!r}; no two decisions may share a line")
                        break
                    claimed[(p, side, n)] = d.get("id")
            if p not in diff:
                err(f"{where}.anchors[{j}]: {p} is not a file in the diff")
            line_range(a, f"{where}.anchors[{j}]", p)
            if p in seen and seen[p].get("attention") == "skim-or-skip":
                err(f"{where}.anchors[{j}]: {p} carries a decision but is marked 'skim-or-skip'; a file with a decision is at least 'worth-a-look'")

    walk = None
    if "walkthrough" in data:
        walk = check_walkthrough(data["walkthrough"], diff, parse_diff_lines(diff_text), seen, decisions, err, text, keys, line_range)

    if errors:
        print(f"{len(errors)} problem(s):")
        for e in errors:
            print(" -", e)
        return 1
    counts = {a: sum(1 for f in files if f.get("attention") == a) for a in ("must-read", "worth-a-look", "skim-or-skip")}
    print(f"OK: tier {risk.get('tier')}; files must-read={counts['must-read']} worth-a-look={counts['worth-a-look']} skim-or-skip={counts['skim-or-skip']}; {len(decisions)} decision(s); "
          + (f"walkthrough {walk[1]} step(s) in {walk[0]} flow(s), {walk[2]} supporting group(s)" if walk else "no walkthrough"))
    return 0


if __name__ == "__main__":
    sys.exit(main())

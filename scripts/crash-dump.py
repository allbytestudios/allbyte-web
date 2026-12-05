"""Dump recent auto crash reports (category "crash", from /api/bugreport).

usage: python scripts/crash-dump.py [--version 1.0.3060] [--code REF] [--n 3]

Prints newest-first JSON: text, meta (version, renderer, sig, code, state, stack)
and the console tail. Used to relay a crash to Arc when the owner says "check
logs". Needs the local AWS profile; the table is never exposed publicly.
"""
import argparse, json, subprocess

ap = argparse.ArgumentParser()
ap.add_argument("--version")
ap.add_argument("--code", help="ref code from the crash overlay (matches meta.ref, meta.code or meta.sig)")
ap.add_argument("--n", type=int, default=3)
a = ap.parse_args()

out = subprocess.run(
    ["aws", "dynamodb", "scan", "--table-name", "allbyte-studio-bug-reports",
     "--filter-expression", "category = :c", "--expression-attribute-values",
     '{":c":{"S":"crash"}}', "--output", "json"],
    capture_output=True, text=True, check=True, shell=False).stdout


def plain(v):
    (t, x), = v.items()
    if t == "M":
        return {k: plain(y) for k, y in x.items()}
    if t == "L":
        return [plain(y) for y in x]
    return x


items = [{k: plain(v) for k, v in it.items()} for it in json.loads(out)["Items"]]
if a.version:
    items = [i for i in items if a.version in i.get("meta", {}).get("gameVersion", "")]
if a.code:
    items = [i for i in items if a.code in (i["meta"].get("ref", ""), i["meta"].get("code", ""), i["meta"].get("sig", ""))
             or a.code in i.get("text", "")]
items.sort(key=lambda i: int(i["ts"]), reverse=True)
print(json.dumps(items[:a.n], indent=1))

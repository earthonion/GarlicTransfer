#!/usr/bin/env python3
"""Check language coverage and formatting without requiring Xcode.

Literal source-label checks are advisory: dynamic strings, interpolated
SwiftUI keys, protocol values and diagnostic text require manual review.
"""
import re
from pathlib import Path
from collections import Counter

root = Path(__file__).resolve().parents[1]
resources = root / "App" / "Resources"
languages = ("en", "es", "fr", "pt-BR", "zh-Hans")
entry = re.compile(r'^\s*"((?:\\.|[^"\\])*)"\s*=\s*"((?:\\.|[^"\\])*)"\s*;', re.M)
placeholder = re.compile(r'%(?:\d+\$)?(?:ll|l)?(?:@|d|f|u)|\{\d+\}')
failed = False

def signature(value):
    return Counter(re.sub(r"%\d+\$", "%", p) for p in placeholder.findall(value))

def load(lang):
    global failed
    path = resources / (lang + ".lproj") / "Localizable.strings"
    content = path.read_text(encoding="utf-8-sig")
    result = {}
    for key, value in entry.findall(content):
        if key in result:
            print(f"::error::{lang}: duplicate key {key}")
            failed = True
        result[key] = value
    if not result:
        print(f"::error::{lang}: no localization entries found")
        failed = True
    return result

reference = load("en")
for lang in languages[1:]:
    values = load(lang)
    for key in sorted(reference.keys() - values.keys()):
        print(f"::error::{lang}: missing {key}")
        failed = True
    for key in sorted(values.keys() - reference.keys()):
        print(f"::error::{lang}: unexpected {key}")
        failed = True
    for key in sorted(reference.keys() & values.keys()):
        if signature(reference[key]) != signature(values[key]):
            print(f"::error::{lang}: format placeholders differ for {key}")
            failed = True
        if not values[key] and reference[key]:
            print(f"::error::{lang}: empty translation for {key}")
            failed = True
    print(f"{lang}: {len(values)} keys")

labels = re.compile(r'\b(?:Text|Button|Label|Section|Toggle|Picker|NavigationLink|TextField|SecureField|navigationTitle|alert|confirmationDialog|LocalizedStringKey)\(\s*"((?:\\.|[^"\\])*)"')
# These exact values are brand/author credits or a hexadecimal example,
# not translatable interface copy. Keep this list narrow and explicit.
verbatim_labels = {
    "0123456789abcdef", "EBT", "GarlicSaves", "GarlicTransfer",
    "GarlicTransfer Enhanced · Rival99900", "GarlicTransfer iOS · jxzvyy",
    "GarlicTransfer · earthonion", "GarlicTransfer · iOS",
}
missing = set()
for path in sorted((root / "App").rglob("*.swift")):
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        for key in labels.findall(line):
            if "\\(" in key or not re.search(r"[A-Za-z]{2}", key):
                continue
            if key not in reference and key not in verbatim_labels:
                missing.add((key, str(path.relative_to(root)), number))
if missing:
    print(f"::notice::{len(missing)} literal label candidates need review (may include brand names or identifiers).")
    for key, path, number in sorted(missing)[:80]:
        print(f"{path}:{number}: {key}")
print(f"English: {len(reference)} keys. Resource parity and placeholders: {'FAILED' if failed else 'passed'}")
raise SystemExit(1 if failed else 0)

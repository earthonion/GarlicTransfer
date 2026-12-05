"""Create a URL-only title index; never download or bundle artwork."""
import json
import re
import sys
from urllib.parse import urlsplit

with open(sys.argv[1], encoding="utf-8") as f:
    games = json.load(f)
index = {}
for game in games:
    cover = game.get("cover")
    if not isinstance(cover, str):
        continue
    u = urlsplit(cover)
    if (u.scheme != "https" or u.netloc != "image.api.playstation.com"
            or not u.path.startswith("/vulcan/") or u.fragment):
        continue
    for title in [game.get("titleId"), *game.get("allTitleIds", [])]:
        if isinstance(title, str) and re.fullmatch(r"PPSA[0-9]{5}", title):
            index.setdefault(title, cover)
if not index:
    raise SystemExit("No usable artwork URLs")
with open(sys.argv[2], "w", encoding="utf-8") as f:
    json.dump(index, f, separators=(",", ":"), sort_keys=True)
print(f"Bundled {len(index)} artwork URLs")

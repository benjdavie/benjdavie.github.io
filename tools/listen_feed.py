#!/usr/bin/env python3
"""Builds listen/feed.json from the channels in listen/channels.txt.

Run by .github/workflows/listen-feed.yml on a schedule. Reads each channel's
public YouTube RSS feed, so no API key or login is needed.
"""
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "listen"
CHANNELS = ROOT / "channels.txt"
ID_CACHE = ROOT / "channel_ids.json"
FEED = ROOT / "feed.json"
PER_CHANNEL = 8
TOTAL = 120

NS = {
    "a": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
    "media": "http://search.yahoo.com/mrss/",
}
UA = {"User-Agent": "Mozilla/5.0 (listen feed builder)", "Accept-Language": "en-US,en"}


def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read().decode("utf-8", "replace")


def channel_page_url(entry):
    e = entry.strip()
    if e.startswith("http"):
        return e
    if e.startswith("@"):
        return "https://www.youtube.com/" + e
    return "https://www.youtube.com/@" + e


def resolve(entry, cache):
    e = entry.strip()
    m = re.search(r"(UC[\w-]{22})", e)
    if m:
        return m.group(1)
    if e in cache:
        return cache[e]
    html = get(channel_page_url(e))
    m = (re.search(r'<link rel="canonical" href="https://www\.youtube\.com/channel/(UC[\w-]{22})"', html)
         or re.search(r'"externalId":"(UC[\w-]{22})"', html)
         or re.search(r'"channelId":"(UC[\w-]{22})"', html))
    if not m:
        raise ValueError("no channel id found")
    cache[e] = m.group(1)
    return cache[e]


def videos(channel_id):
    xml = get(f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}")
    root = ET.fromstring(xml)
    author = root.findtext("a:author/a:name", default="", namespaces=NS) or root.findtext("a:title", default="", namespaces=NS)
    out = []
    for e in root.findall("a:entry", NS)[:PER_CHANNEL]:
        vid = e.findtext("yt:videoId", namespaces=NS)
        link = e.find("a:link", NS)
        href = link.get("href", "") if link is not None else ""
        if not vid or "/shorts/" in href:
            continue
        out.append({
            "id": vid,
            "title": e.findtext("a:title", default="", namespaces=NS),
            "channel": author,
            "published": e.findtext("a:published", default="", namespaces=NS),
        })
    return out


def main():
    entries = [l.strip() for l in CHANNELS.read_text().splitlines()
               if l.strip() and not l.strip().startswith("#")]
    cache = json.loads(ID_CACHE.read_text()) if ID_CACHE.exists() else {}
    all_videos, failed = [], []
    for entry in entries:
        try:
            all_videos += videos(resolve(entry, cache))
        except Exception as ex:  # one bad channel shouldn't stop the rest
            failed.append(entry)
            print(f"skip {entry}: {ex}", file=sys.stderr)
    all_videos.sort(key=lambda v: v["published"], reverse=True)
    seen, unique = set(), []
    for v in all_videos:
        if v["id"] not in seen:
            seen.add(v["id"])
            unique.append(v)
    ID_CACHE.write_text(json.dumps(cache, indent=1, sort_keys=True) + "\n")
    FEED.write_text(json.dumps({"videos": unique[:TOTAL], "failed": failed}, indent=1) + "\n")
    print(f"{len(unique[:TOTAL])} videos from {len(entries) - len(failed)}/{len(entries)} channels")


if __name__ == "__main__":
    main()

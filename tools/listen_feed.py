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
LENGTHS = ROOT / "lengths.json"
PER_CHANNEL = 15
TOTAL = 200
MIN_SECONDS = 20 * 60  # long-form only: podcasts, talks, debates, essays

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


def channel_lengths(channel_id, tab):
    """Video id -> length in seconds, read from a channel's Videos or Live tab."""
    html = get(f"https://www.youtube.com/channel/{channel_id}/{tab}")
    m = re.search(r"var ytInitialData = (\{.*?\});</script>", html)
    if not m:
        return {}
    found = {}

    def walk(o):
        if isinstance(o, dict):
            if "lockupViewModel" in o:
                lv = o["lockupViewModel"]
                t = re.search(r'"text": "(\d+(?::\d+){1,2})"', json.dumps(lv))
                if lv.get("contentId") and t:
                    secs = 0
                    for part in t.group(1).split(":"):
                        secs = secs * 60 + int(part)
                    found[lv["contentId"]] = secs
                return
            if "videoRenderer" in o:
                vr = o["videoRenderer"]
                t = vr.get("lengthText", {}).get("simpleText")
                if t:
                    secs = 0
                    for part in t.split(":"):
                        secs = secs * 60 + int(part)
                    found[vr["videoId"]] = secs
                return
            for x in o.values():
                walk(x)
        elif isinstance(o, list):
            for x in o:
                walk(x)

    walk(json.loads(m.group(1)))
    return found


def fill_lengths(channel_id, vids, lengths):
    """Look up lengths only for videos we haven't seen before."""
    for tab in ("videos", "streams"):
        missing = [v["id"] for v in vids if v["id"] not in lengths]
        if not missing:
            return
        try:
            got = channel_lengths(channel_id, tab)
        except Exception as ex:
            print(f"lengths {channel_id}/{tab}: {ex}", file=sys.stderr)
            continue
        for vid in missing:
            if vid in got:
                lengths[vid] = got[vid]
    # Still unknown (members-only, upcoming, etc.): remember as 0 so we don't refetch forever.
    for v in vids:
        lengths.setdefault(v["id"], 0)


def main():
    entries = [l.strip() for l in CHANNELS.read_text().splitlines()
               if l.strip() and not l.strip().startswith("#")]
    cache = json.loads(ID_CACHE.read_text()) if ID_CACHE.exists() else {}
    lengths = json.loads(LENGTHS.read_text()) if LENGTHS.exists() else {}
    all_videos, failed = [], []
    for entry in entries:
        try:
            cid = resolve(entry, cache)
            vids = videos(cid)
            fill_lengths(cid, vids, lengths)
            for v in vids:
                v["seconds"] = lengths.get(v["id"], 0)
            all_videos += [v for v in vids if v["seconds"] >= MIN_SECONDS]
        except Exception as ex:  # one bad channel shouldn't stop the rest
            failed.append(entry)
            print(f"skip {entry}: {ex}", file=sys.stderr)
    all_videos.sort(key=lambda v: v["published"], reverse=True)
    seen, unique = set(), []
    for v in all_videos:
        if v["id"] not in seen:
            seen.add(v["id"])
            unique.append(v)
    keep = {v["id"] for v in all_videos} | set(list(lengths)[-4000:])
    LENGTHS.write_text(json.dumps({k: lengths[k] for k in lengths if k in keep}, separators=(",", ":")) + "\n")
    ID_CACHE.write_text(json.dumps(cache, indent=1, sort_keys=True) + "\n")
    FEED.write_text(json.dumps({"videos": unique[:TOTAL], "failed": failed}, indent=1) + "\n")
    print(f"{len(unique[:TOTAL])} videos from {len(entries) - len(failed)}/{len(entries)} channels")


if __name__ == "__main__":
    main()

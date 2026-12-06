// Builds one page per show at /shows/<date>-<venue>/ from the SHOWS list in index.html,
// each with Google event info (schema.org MusicEvent), and lists them in sitemap.xml.
// GitHub runs this by itself whenever index.html changes (.github/workflows/show-pages.yml).
//
// Optional extra fields you can add to a show in index.html:
//   time: "21:00"       start time (24h, Salt Lake / venue local time)
//   doors: "20:00"      doors time
//   age: "21+"          age limit
//   price: "$15"        ticket price text
//   name: "..."         what Google should call the event (otherwise it's made for you)
//   address: "..."      street address, if the venue isn't in VENUES below

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SITE = "https://auxo.love";

// venue addresses, so you only type the venue name in index.html
const VENUES = {
  "International": { street: "342 S State St", zip: "84111", full: "International Bar" },
  "Kilby Court": { street: "741 S Kilby Ct", zip: "84101" },
  "Utah State Fairpark": { street: "155 N 1000 W", zip: "84116" },
  "The Urban Lounge": { street: "241 S 500 E", zip: "84102" },
  "Metro Music Hall": { street: "615 W 100 S", zip: "84101" },
  "Fortune Sound Club": { street: "147 E Pender St", zip: "V6A 1T6" }
};

// ---- read SHOWS out of index.html ----
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const m = html.match(/var SHOWS = (\[[\s\S]*?\n\]);/);
if (!m) throw new Error("couldn't find 'var SHOWS = [ ... ];' in index.html");
const SHOWS = Function('"use strict"; return (' + m[1] + ");")();

// ---- helpers ----
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const slugify = s => String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const showSlug = s => s.date + "-" + slugify(s.venue); // keep in sync with showSlug() in index.html

function tzFor(s) { return /,\s*BC$/.test(s.city) ? "America/Vancouver" : "America/Denver"; }
function offset(date, time, tz) {
  // "-07:00" style offset for that local date/time in that time zone
  const guess = new Date(date + "T" + time + ":00Z");
  const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" })
    .formatToParts(guess).find(p => p.type === "timeZoneName").value; // "GMT-07:00"
  return part === "GMT" ? "+00:00" : part.slice(3);
}
const iso = (s, t) => t ? s.date + "T" + t + ":00" + offset(s.date, t, tzFor(s)) : s.date;
function niceDate(d) {
  return new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}
function niceTime(t) {
  const [h, mm] = t.split(":").map(Number);
  return (h % 12 || 12) + (mm ? ":" + String(mm).padStart(2, "0") : "") + (h < 12 ? " AM" : " PM");
}
function eventName(s) {
  if (s.name) return s.name;
  const base = s.title.replace(/\s*\(.*?\)\s*$/, "").trim(); // drop "(sold out!)" etc
  if (/^auxo\.?$/i.test(base)) return "AUXO. at " + (VENUES[s.venue] && VENUES[s.venue].full || s.venue);
  if (base.toLowerCase() === s.venue.toLowerCase()) return "AUXO. at " + base;
  return base + " with AUXO. at " + s.venue;
}
function place(s) {
  const v = VENUES[s.venue] || {};
  const [locality, region] = s.city.split(",").map(x => x.trim());
  const addr = { "@type": "PostalAddress" };
  if (s.address || v.street) addr.streetAddress = s.address || v.street;
  addr.addressLocality = locality;
  if (region) addr.addressRegion = region;
  if (v.zip) addr.postalCode = v.zip;
  addr.addressCountry = region === "BC" ? "CA" : "US";
  return { "@type": "Place", name: v.full || s.venue, address: addr };
}
function addressLine(p) {
  const a = p.address;
  return [a.streetAddress, a.addressLocality, [a.addressRegion, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

// ---- build ----
const today = new Date().toISOString().slice(0, 10);
const outDir = path.join(ROOT, "shows");
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const sorted = SHOWS.slice().sort((a, b) => a.date < b.date ? 1 : -1);
const urls = [];

for (const s of sorted) {
  const slug = showSlug(s);
  const url = SITE + "/shows/" + slug + "/";
  const name = eventName(s);
  const loc = place(s);
  const upcoming = s.date >= today;
  const others = s.w ? s.w.split(",").map(x => x.trim()).filter(Boolean) : [];
  const image = SITE + "/" + (s.poster || "v2/photos/hero.jpg");
  const desc = name + " on " + niceDate(s.date) + (s.time ? " at " + niceTime(s.time) : "") +
    " in " + s.city + "." + (others.length ? " With " + others.join(", ") + "." : "") +
    " AUXO. is Ben Davie + Austin Cannon, a drum and bass duo from Salt Lake City, Utah." + (s.age ? " " + s.age + "." : "");

  const ev = {
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    "@id": url + "#event",
    name,
    description: desc,
    url,
    image: [image],
    startDate: iso(s, s.time),
    eventStatus: "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    location: loc,
    performer: [
      { "@type": "MusicGroup", "@id": SITE + "/#auxo", name: "AUXO.", url: SITE + "/" },
      ...others.map(n => ({ "@type": "PerformingGroup", name: n }))
    ]
  };
  if (s.doors) ev.doorTime = iso(s, s.doors);
  if (s.age) ev.typicalAgeRange = s.age;
  if (s.tickets) {
    ev.offers = { "@type": "Offer", url: s.tickets, availability: "https://schema.org/InStock" };
    if (s.price) {
      const n = String(s.price).replace(/[^0-9.]/g, "");
      if (n) { ev.offers.price = n; ev.offers.priceCurrency = "USD"; }
    }
  }

  const pics = (s.poster ? [{ src: s.poster, cap: "poster" }] : []).concat(s.pics || []);
  const mapUrl = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(loc.name + ", " + addressLine(loc));

  const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(name)} | ${esc(niceDate(s.date))}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<link rel="icon" href="/v2/logos/auxo-shield.png">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(name)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<script type="application/ld+json">
${JSON.stringify(ev, null, 1)}
</script>
<style>
body{background:#fff;color:#000;font-family:"Neue Haas Grotesk Display Pro","Helvetica Neue",Helvetica,Arial,sans-serif;font-size:17px;line-height:1.45;margin:16px auto;padding:0 16px;max-width:760px}
a{color:#0000ee}a:visited{color:#551a8b}
h1{font-weight:300;font-size:40px;letter-spacing:-.01em;line-height:1.1;margin:24px 0 12px}
hr{border:0;border-top:2px solid #000;margin:24px 0}
.mark{background:#ff0}
.tix{display:inline-block;border:2px solid #000;padding:6px 14px;margin:8px 0;font-weight:bold;text-decoration:none;color:#000;background:#ff0}
.pics{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}
.pics figure{margin:0;max-width:360px}.pics img{width:100%;height:auto;border:1px solid #000}
figcaption{font-size:13px}
table td{padding:2px 12px 2px 0;vertical-align:top}
</style>
</head>
<body>
<p><a href="/">AUXO.</a> / <a href="/#shows">shows</a></p>
<h1>${esc(name)}</h1>
${upcoming ? '<p><span class="mark"><b>upcoming</b></span></p>' : "<p><small>(this show already happened)</small></p>"}
<table>
<tr><td><b>when</b></td><td><time datetime="${esc(ev.startDate)}">${esc(niceDate(s.date))}</time>${s.time ? ", " + esc(niceTime(s.time)) : ""}${s.doors ? " <small>(doors " + esc(niceTime(s.doors)) + ")</small>" : ""}</td></tr>
<tr><td><b>where</b></td><td>${esc(loc.name)}<br><small><a href="${esc(mapUrl)}">${esc(addressLine(loc))}</a></small></td></tr>
<tr><td><b>who</b></td><td><a href="/">AUXO.</a> (Ben Davie + Austin Cannon)${others.length ? "<br><small>w/ " + esc(others.join(", ")) + "</small>" : ""}</td></tr>
${s.age ? `<tr><td><b>ages</b></td><td>${esc(s.age)}</td></tr>\n` : ""}${s.price ? `<tr><td><b>price</b></td><td>${esc(s.price)}</td></tr>\n` : ""}</table>
${upcoming && s.tickets ? `<p><a class="tix" href="${esc(s.tickets)}">GET TICKETS</a></p>` : ""}
${s.link || s.watch ? "<p>" + [s.link ? `<a href="${esc(s.link)}">more info</a>` : "", s.watch ? `<a href="${esc(s.watch)}">watch the set</a>` : ""].filter(Boolean).join(" | ") + "</p>" : ""}
${pics.length ? '<div class="pics">' + pics.map(p => `<figure><img src="/${esc(p.src)}" alt="${esc(name)} ${esc(p.cap || "photo")}" loading="lazy"><figcaption>${p.cap ? esc(p.cap) + ". " : ""}${p.by ? "photo: " + esc(p.by) : ""}</figcaption></figure>`).join("") + "</div>" : ""}
<hr>
<p>AUXO. is a drum and bass / electronic duo from Utah. <a href="/#listen">listen</a> | <a href="/#shows">all shows</a> | <a href="https://www.instagram.com/benauxo/">instagram</a> | booking: <a href="mailto:auxodnb@gmail.com">auxodnb@gmail.com</a></p>
</body>
</html>
`;
  fs.mkdirSync(path.join(outDir, slug), { recursive: true });
  fs.writeFileSync(path.join(outDir, slug, "index.html"), page);
  urls.push(url);
}

// ---- sitemap: replace the block between the shows markers ----
const smPath = path.join(ROOT, "sitemap.xml");
let sm = fs.readFileSync(smPath, "utf8");
const block = "  <!-- shows:start (made by tools/show_pages.js) -->\n" +
  urls.map(u => "  <url><loc>" + u + "</loc></url>").join("\n") + "\n  <!-- shows:end -->";
if (/<!-- shows:start[\s\S]*?shows:end -->/.test(sm)) sm = sm.replace(/  <!-- shows:start[\s\S]*?shows:end -->/, block);
else sm = sm.replace("</urlset>", block + "\n</urlset>");
fs.writeFileSync(smPath, sm);

console.log("made " + urls.length + " show pages");

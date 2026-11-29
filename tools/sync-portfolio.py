#!/usr/bin/env python3
"""Copy bendavieportfolio/index.html to /portfolio.html (served at auxo.love/portfolio).

Every path that points into the bendavieportfolio folder is rewritten to an absolute
/bendavieportfolio/... path, so both URLs share the same images, videos and sounds.
Run from the repo root:  python3 tools/sync-portfolio.py
"""
import re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
src = (root / 'bendavieportfolio' / 'index.html').read_text()
names = ['images/', 'ben-davie-resume.pdf', 'favicon.ico', 'sound-playground.html', 'sitemap.xml']
pat = re.compile(r'(?<![\w/.\-])(' + '|'.join(re.escape(n) for n in names) + ')')
out = pat.sub(lambda m: '/bendavieportfolio/' + m.group(1), src)
out = out.replace('<head>', '<head>\n  <!-- generated from bendavieportfolio/index.html by tools/sync-portfolio.py: edit that file, then re-run -->', 1)
(root / 'portfolio.html').write_text(out)
print('portfolio.html written,', len(pat.findall(src)), 'paths rewritten')

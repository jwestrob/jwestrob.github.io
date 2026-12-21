#!/usr/bin/env python3
"""
Render posts/*.md into static pages under blog/, and list them in sitemap.xml.

Each post is a file named YYYY-MM-DD-some-slug.md that starts with:

    ---
    title: The title
    description: One sentence for the blog list and search results.
    ---

The date and address come from the file name: /blog/some-slug/.
blog/ is generated in full on every run, so edit posts/, never blog/.

Usage:  python3 scripts/build_blog.py      (needs: pip install markdown)
"""
from datetime import date
from html import escape
from pathlib import Path
import re
import shutil
import sys

import markdown

ROOT = Path(__file__).resolve().parent.parent
POSTS = ROOT / "posts"
BLOG = ROOT / "blog"
SITEMAP = ROOT / "sitemap.xml"
SITE = "https://jwestrob.github.io"

NAME = re.compile(r"(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md")
FRONT = re.compile(r"\A---\n(.*?)\n---\n(.*)\Z", re.S)
SITEMAP_BLOCK = re.compile(r"(  <!-- blog -->\n).*?(  <!-- /blog -->\n)", re.S)

PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#000000">
  <meta name="color-scheme" content="dark">
  <title>{title} · Jacob West-Roberts</title>
  <meta name="description" content="{description}">
  <link rel="canonical" href="{url}">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=STIX+Two+Text:ital,wght@0,400..700;1,400..700&amp;display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <p class="brand"><a href="/">Jacob West-Roberts</a></p>
    <nav class="site-nav" aria-label="Primary navigation">
      <a href="/projects/">Projects</a>
      <a href="/publications/">Papers</a>
      <a href="/blog/"{current}>Blog</a>
      <a href="/art/">Art</a>
      <a href="/about/">About</a>
    </nav>
  </header>

  <main id="main">
{main}
  </main>

  <footer class="site-footer">
    <p>© <span id="current-year">{year}</span> Jacob West-Roberts, Banfield Lab, UC Berkeley</p>
    <nav aria-label="Elsewhere">
      <a href="mailto:jacobwestroberts@gmail.com">Email</a>
      <a href="https://github.com/jwestrob" target="_blank" rel="noopener">GitHub</a>
      <a href="https://scholar.google.com/citations?user=AqcNAskAAAAJ" target="_blank" rel="noopener">Google Scholar</a>
      <a href="https://linkedin.com/in/jwestrob" target="_blank" rel="noopener">LinkedIn</a>
      <a href="https://orcid.org/0009-0002-3516-2666" target="_blank" rel="noopener">ORCID</a>
    </nav>
  </footer>
  <script type="module" src="/js/site.js"></script>
</body>
</html>
"""


def read_post(path):
    name = NAME.fullmatch(path.name)
    if not name:
        sys.exit(f"{path}: name it YYYY-MM-DD-some-slug.md")
    front = FRONT.match(path.read_text(encoding="utf-8"))
    if not front:
        sys.exit(f"{path}: must start with a --- block holding title and description")
    fields = {}
    for line in front[1].splitlines():
        key, _, value = line.partition(":")
        fields[key.strip()] = value.strip()
    for key in ("title", "description"):
        if not fields.get(key):
            sys.exit(f"{path}: missing {key}")
    return {
        "slug": name[2],
        "date": date.fromisoformat(name[1]),
        "title": escape(fields["title"]),
        "description": escape(fields["description"]),
        "body": markdown.markdown(
            front[2],
            extensions=["fenced_code", "tables", "footnotes", "smarty"],
            extension_configs={"footnotes": {"SEPARATOR": "-"}},
        ),
    }


def time_tag(day):
    return f'<time datetime="{day}">{day:%B} {day.day}, {day.year}</time>'


def write_page(directory, **fields):
    directory.mkdir(parents=True, exist_ok=True)
    page = PAGE.format(year=date.today().year, **fields)
    (directory / "index.html").write_text(page, encoding="utf-8")


def main():
    posts = [read_post(path) for path in POSTS.glob("*.md")]
    posts.sort(key=lambda post: (post["date"], post["slug"]), reverse=True)
    slugs = [post["slug"] for post in posts]
    if len(slugs) != len(set(slugs)):
        sys.exit("Two posts share the same slug")

    shutil.rmtree(BLOG, ignore_errors=True)

    for post in posts:
        write_page(
            BLOG / post["slug"],
            title=post["title"],
            description=post["description"],
            url=f"{SITE}/blog/{post['slug']}/",
            current="",
            main=f"""    <article class="post">
      <header class="post-head">
        <p class="note">{time_tag(post["date"])}</p>
        <h1>{post["title"]}</h1>
      </header>
      <div class="prose post-body">
{post["body"]}
      </div>
      <p class="note post-back"><a href="/blog/">All posts</a></p>
    </article>""",
        )

    if posts:
        rows = "\n".join(
            f"""      <li>
        <a class="row row--post" href="/blog/{post["slug"]}/">
          <span class="row-meta">{time_tag(post["date"])}</span>
          <span>
            <span class="row-name">{post["title"]}</span>
            <span class="row-desc">{post["description"]}</span>
          </span>
        </a>
      </li>"""
            for post in posts
        )
        listing = f'    <ul class="rows post-list">\n{rows}\n    </ul>'
    else:
        listing = "    <p>No posts yet.</p>"

    write_page(
        BLOG,
        title="Blog",
        description="Blog posts by Jacob West-Roberts.",
        url=f"{SITE}/blog/",
        current=' aria-current="page"',
        main=f'    <header class="page-head">\n      <h1>Blog</h1>\n    </header>\n\n{listing}',
    )

    entries = f"  <url><loc>{SITE}/blog/</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>\n"
    for post in posts:
        entries += f"  <url><loc>{SITE}/blog/{post['slug']}/</loc><lastmod>{post['date']}</lastmod><priority>0.7</priority></url>\n"
    sitemap, count = SITEMAP_BLOCK.subn(
        lambda block: block[1] + entries + block[2], SITEMAP.read_text(encoding="utf-8")
    )
    if count != 1:
        sys.exit("sitemap.xml: expected one <!-- blog --> ... <!-- /blog --> block")
    SITEMAP.write_text(sitemap, encoding="utf-8")
    print(f"Built {len(posts)} post(s)")


if __name__ == "__main__":
    main()

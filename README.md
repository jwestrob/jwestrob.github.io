# Jacob West-Roberts — personal site

A small, dependency-free static site. Each main route is its own HTML document:

- `/` — home and one real predicted structure
- `/about/` — brief bio, work history, and contact details
- `/projects/` — Sharur, giant proteins, Talea, ELSA, Aksha, and Gaia
- `/publications/` — Google Scholar-backed papers
- `/blog/` — posts, generated from Markdown in `posts/`
- `/art/` — browser experiments, each with a thumbnail in `assets/images/art/`

`/contact/` redirects to the contact section of `/about/`.

There is no single-page router and no framework. Normal links load normal pages.

## Local preview

```bash
npm run dev
```

Open `http://127.0.0.1:8000/`.

## Blog

Write a post as `posts/YYYY-MM-DD-some-slug.md`:

```markdown
---
title: The title
description: One sentence for the blog list and search results.
---

Text in Markdown.
```

Then run `npm run blog` (needs `pip install markdown`) and commit both `posts/`
and `blog/`. The post appears at `/blog/some-slug/`. Every run regenerates
`blog/` and the blog entries in `sitemap.xml`, so edit only the Markdown. Put
images in `assets/images/blog/` and link them as `/assets/images/blog/name.png`.

## Google Scholar data

The papers page renders `data/scholar.json`. Refresh it with:

```bash
python3 scripts/update_scholar.py
```

Google Scholar does not provide a supported public-profile API. The refresh
script makes one low-frequency request to Jacob's public profile, validates the
response, and atomically replaces the checked-in snapshot. A scheduled GitHub
Action runs it weekly. The site never depends on Scholar at page-load time, so
rate limiting or an outage there does not break the publication list.

Each title links to its Scholar detail record. Citation counts with a cited-by
record link directly to that Scholar result.

## Structure

The home page loads one compact C-alpha trace,
`data/structures/protein-fragment.json`, and draws it twice with the Canvas 2D
API. Both drawings are colored by per-residue pLDDT (gold above 90, warm gray
from 70 to 90).

- **The chain in three dimensions.** A line through the alpha carbons, with
  nearer parts drawn last over a black outline and a blurred copy behind for
  glow. On a first visit the chain draws itself from one end to the other;
  `#notrace` in the address, an in-site link back to the home page, or a
  reduced-motion setting starts with it drawn. Desktop then gets a slow turn
  about the model's flattest axis. Phones and low-power machines hold still
  until dragged.
- **The contact frieze.** The same chain laid flat: each mark is a pair of
  residues within 8 Å that sit 4 to 48 apart in sequence, placed at their
  midpoint and raised by their separation. The repeat length in the caption is
  measured in the browser from this pattern.

Pointing at either drawing marks the same residue on the other. The scale bar
is derived from the 3.8 Å spacing of neighboring alpha carbons.

`python3 scripts/make_frieze.py` (numpy and Pillow) renders the frieze as
still images for the footer strip and the Projects page. Rerun it after
replacing the structure.

To prepare another trace from a Protenix mmCIF:

```bash
python3 scripts/prepare_structure.py MODEL.cif data/structures/model.json \
  --id model --label "Protein label" --segment "chunk 001"
```

## Quaternion Julia

`quaternion_julia.html` is the page and its controls; `assets/js/julia.js` holds
the mathematics, the shader, and the map from a sequence to a shape. The piece
draws a cheaper picture at reduced resolution while anything moves, then
refines in bands once it is at rest and stops drawing when it has converged.
The address keeps the current shape (`#c=…&w=…`), `#still` starts paused,
and `#about` or `#sequence` opens a panel. `window.piece` is there for the
console.

## Checks

```bash
npm run validate
npm run build
```

The older generative pieces remain standalone pages and are intentionally kept
off the main site's rendering path.

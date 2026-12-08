# Jacob West-Roberts — personal site

A small, dependency-free static site. Each main route is its own HTML document:

- `/` — home and one real predicted structure
- `/about/` — brief bio, work history, and contact details
- `/projects/` — Sharur, giant proteins, Talea, ELSA, Aksha, and Gaia
- `/publications/` — Google Scholar-backed papers
- `/art/` — browser experiments, each with a thumbnail in `assets/images/art/`

`/contact/` redirects to the contact section of `/about/`.

There is no single-page router and no framework. Normal links load normal pages.

## Local preview

```bash
npm run dev
```

Open `http://127.0.0.1:8000/`.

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

The home page loads one compact C-alpha trace:
`data/structures/protein-fragment.json`.

The model is drawn with the Canvas 2D API as a line through the alpha
carbons, colored by per-residue pLDDT in the standard confidence bands (gold above
90, warm gray from 70 to 90). Nearer
parts of the chain are drawn last, each over a black outline. Desktop gets a
slow turn about the model's flattest axis. Phones, reduced-motion devices, and
low-power machines get a still drawing that turns only when dragged. The raw
structure payload is about 75 KB.

To prepare another trace from a Protenix mmCIF:

```bash
python3 scripts/prepare_structure.py MODEL.cif data/structures/model.json \
  --id model --label "Protein label" --segment "chunk 001"
```

## Checks

```bash
npm run validate
npm run build
```

The older generative pieces remain standalone pages and are intentionally kept
off the main site's rendering path.

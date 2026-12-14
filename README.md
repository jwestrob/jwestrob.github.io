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

## Art pieces

Each piece is one page at the site root plus a module in `assets/js/`. The page
holds the notes and the controls; the module holds the mathematics and the
drawing. All five share `assets/css/piece.css` for the header, the notes panel,
the controls, and the small inset figure, and `assets/js/piece.js` for the
status line, saving a picture, recording a film, and keeping settings in the
page address. `assets/js/glow.js` is a finishing pass (halo and exposure) used
by Hyperspin, Heliophase, and Quasicrystal.

On every piece `#still` starts paused, `#about` opens the notes, and
`window.piece` is there for the console.

- **Clock Torus** (`clock_torus.html`) is generated outside this repository; the
  page carries its own data and script.
- **Heliophase** (`heliophase.html`, `assets/js/heliophase.js`): a sunflower
  lattice of points pushed in and out by two spherical harmonics, with a line
  between spiral neighbors the wave moves in opposite directions. The wave's
  height at every point is worked out on the CPU each frame and handed to the
  GPU in a small float texture. Every candidate line is an instance that looks
  up its two ends there and is dropped when they moved the same way. A click
  strikes the star: the bump is a sum of zonal harmonics, each swinging at its
  own rate, tabulated once per strike per frame. `assets/js/chime.js` plays a
  strike as sine tones at those same rates. The angle of the lattice is a
  setting; at the golden angle, with the other defaults, the picture is the
  original starburst.
- **Hyperspin** (`hyperspin.html`, `assets/js/hyperspin.js`): spin waves drawn
  as threads on the 3-sphere. Threads are circles (Hopf fibers) or torus knots.
  The wave comes from two coupled spins (a Clebsch–Gordan series) or from stars
  on a globe (one spin pointing at each star). Either has one value per thread,
  so it is computed once per thread on the CPU and each thread is drawn as a
  ribbon. The thread count drops by itself when frames run slow.
- **Quaternion Julia** (`quaternion_julia.html`, `assets/js/julia.js`): draws a
  cheaper picture at reduced resolution while anything moves, then refines in
  bands once it is at rest and stops drawing when it has converged. `#sequence`
  opens the panel that shapes it from a DNA or protein sequence.
- **Quasicrystal** (`quasicrystal.html`, `assets/js/quasicrystal.js`): an
  icosahedral cut through a six-dimensional lattice. The geometry is in
  `assets/js/quasilattice.js`, which has no drawing code and runs in Node. The
  window test runs in the vertex shader, so sliding the slice costs nothing.

## Checks

```bash
npm run validate
npm run build
```

The art pieces are standalone pages, kept off the main site's rendering path.

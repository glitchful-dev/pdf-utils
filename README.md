# pdf-utils

Browser-only PDF utilities, deployed at <https://pdf.glitchful.dev>.

Everything happens in the browser. Files are never uploaded, and there is no server. The built page also carries a
content security policy that lets it connect only to its own origin, so the browser itself blocks anything else, in the
page and in its workers.

## Tools

- **Scan**: photograph paper pages and get a clean, searchable PDF to save or share. The page is outlined live, taken by itself once it holds still, laid flat even when the paper is curved, and freed of shadows. Corners, order and looks can be changed afterwards, and photos work as well as the camera.
- **Merge**: join PDFs in any order. Links, bookmarks, form fields and layers are kept. Locked files can be unlocked on the spot; damaged ones are named and left out.
- **Pages**: see the pages of a PDF, then reorder, rotate, remove, extract or split them. Nothing of a removed page stays in the new file.
- **Images**: turn photos, scans and screenshots into one PDF, the right way up and without their location and camera details.
- **Password**: add a password (AES-256), or remove one you know.

Known limits: accessibility tags and attachments are lost when files are merged or pages removed (rotating and reordering
keep them), and any change to a digitally signed PDF makes its signature invalid.

## Scanning

- **The pages lie in a row, with the camera at its end.** Swipe sideways to move along it, down to close what is open. In the camera, swipe a small
  page off the row to remove it, or tap it to look at it. Everything that is removed can be brought back for a minute.
- **On a phone**, add the site to the home screen to open the scanner like an app. On an iPhone, an app opened that way asks for the camera
  each time it starts. To be asked only once, turn off "Open as Web App" when adding it, and set Camera to Allow in Safari's settings for the site.
- **Pages are kept on the device** while a scan is unfinished, so a reload loses nothing. "Start new scan" and "Remove" delete them for good a
  minute later, or when the page is closed. The PDF is the copy to keep: browsers clear what they store for sites that aren't visited.
- **Text** is recognised in Czech and English. The first scan downloads about 7 MB for that, and 4 MB for finding pages. If the connection is
  lost once scanning has started, it goes on, and the PDF only can't be searched. Opening the site needs a connection.
- **Stapled sets** can stay stapled: turn a page over and scan the next one. The corner under the fold is worked out from the rest.
- **Curved, creased and folded paper** is laid flat by following its edges and its lines of writing. Corners set by hand stay where they were
  put. "Undo straightening" in the menu of a page leaves it as it was photographed.
- **Pages that run out of the photo** are followed past its edge, so that what can be seen of them comes out straight and whole. The camera says so
  and waits for the whole page; its button takes the picture anyway.
- **Weak spots**: pages in an untidy pile, on a pad or on a clipboard with sheets flipped over its top may need their corners set by hand. Strong
  curls and deep zigzag folds are only partly laid flat, and strips more than four times as long as wide, such as long receipts, not at all.

Pages are found by [DocCornerNet](https://github.com/mapo80/DocCornerNet-CoordClass), a small neural network, in the engine of
[scanic](https://github.com/marquaye/scanic). Both are MIT licensed; the pictures it was trained on have mixed terms of their own. Of the four sets
of weights in `src/worker/weights`, `second` is scanic's own (scanic-ml 0.3.0). `whole` and `close` are trained further from it: on pictures of
stapled sets and piles rendered for this, and on the pictures it was made with, less those for research only. `beyond` learned from the same
pictures, cropped so that pages run out of them. No network is needed for curved paper. Text is read by
[Tesseract](https://github.com/naptha/tesseract.js).

## How it works

- `src/lib`: the PDF logic, with no browser code, on [@cantoo/pdf-lib](https://github.com/cantoo-scribe/pdf-lib), a maintained fork of pdf-lib that can encrypt and decrypt.
- `src/lib/scan`: finding, following, flattening, straightening and cleaning pages, also free of browser code, so that it can be tested and measured without one.
- `src/worker`: runs that logic off the main thread, draws page previews with [pdf.js](https://mozilla.github.io/pdf.js/), and reads text.
- `src/tools`, `src/ui`: the interface, built with the [Glitchful design system](https://ds.glitchful.dev/llms.txt). `src/app.css` is layout only.

## Development

```bash
npm install
npm run dev
npm test
```

## Build

```bash
npm run build
npm run preview
```

## Deployment

Pushes to `main` are built and deployed to GitHub Pages by `.github/workflows/deploy.yml`.

To finish wiring up the custom domain:

1. In the repo: **Settings → Pages → Source = GitHub Actions**.
2. Confirm **Settings → Pages → Custom domain** is set to `pdf.glitchful.dev` (the `public/CNAME` file ships this with each build).
3. DNS: `CNAME pdf → glitchful-dev.github.io.`

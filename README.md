# pdf-utils

Browser-only PDF utilities, deployed at <https://pdf-utils.glitchful.dev>.

Everything happens in the browser. Files are never uploaded, and there is no server. The built page also carries a
content security policy that lets it connect only to its own origin, so the browser itself blocks anything else, in the
page and in its workers.

## Tools

- **Merge**: join PDFs in any order. Links, bookmarks, form fields and layers are kept. Locked files can be unlocked on the spot; damaged ones are named and left out.
- **Pages**: see the pages of a PDF, then reorder, rotate, remove, extract or split them. Nothing of a removed page stays in the new file.
- **Images**: turn photos, scans and screenshots into one PDF, the right way up and without their location and camera details.
- **Password**: add a password (AES-256), or remove one you know.

Known limits: accessibility tags and attachments are lost when files are merged or pages removed (rotating and reordering
keep them), and any change to a digitally signed PDF makes its signature invalid.

## How it works

- `src/lib`: the PDF logic, with no browser code, on [@cantoo/pdf-lib](https://github.com/cantoo-scribe/pdf-lib), a maintained fork of pdf-lib that can encrypt and decrypt.
- `src/worker`: runs that logic off the main thread, and draws page previews with [pdf.js](https://mozilla.github.io/pdf.js/).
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
2. Confirm **Settings → Pages → Custom domain** is set to `pdf-utils.glitchful.dev` (the `public/CNAME` file ships this with each build).
3. DNS: `CNAME pdf-utils → glitchful-dev.github.io.`

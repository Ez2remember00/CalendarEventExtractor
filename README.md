# Calendar Event Extractor

A small, single-file web app that pulls events out of a PDF, an Excel/CSV
file, or a webpage, and exports them as a standard `.ics` file — the format
iCloud Calendar, Google Calendar, and Outlook all import natively.

It ships as **one self-contained HTML file** with no server and no external
requests. You open it straight from disk (`file://...`) and everything —
PDF parsing, spreadsheet parsing, event extraction, and `.ics` generation —
runs client-side in the browser. Nothing you feed it ever leaves your
computer.

## Quick start

```bash
npm install
npm run build
```

This produces `dist/calendar-event-extractor.html` — open that file in your
browser (double-click it, or `open dist/calendar-event-extractor.html` on
macOS). That single file is the whole app; it's what you'd distribute or
bookmark.

## How it works

The pipeline is the same regardless of source: get to a table of
**rows of cells**, let the user confirm which column means what, then turn
the mapped rows into events.

1. **Extraction** (`src/app.js`) turns whatever you give it into rows:
   - **PDF** — uses [pdf.js](https://github.com/mozilla/pdf.js) to get each
     text run's position on the page, then reconstructs table rows/columns
     from those positions. Because a single table row is often wrapped
     across two baselines in the PDF (e.g. "Frontier Sports" / "Complex B2"
     stacked in one cell), row grouping uses an adaptive threshold: it looks
     at the gaps between text baselines, and picks the split point between
     "wrapped line within a row" and "next row" automatically ([Otsu's
     method](https://en.wikipedia.org/wiki/Otsu%27s_method) on the gap
     distribution) rather than a hardcoded row height. Columns are found by
     clustering the x-coordinates where text runs start.
   - **Excel / CSV** — uses [SheetJS](https://sheetjs.com/) to read the
     sheet directly into rows of cells. Multi-sheet workbooks prompt for
     which sheet to use.
   - **Saved webpage / HTML paste** — uses `DOMParser` to find the largest
     `<table>` on the page and reads its rows/cells directly.
   - **Plain pasted text** (no table markup) — falls back to splitting on
     tabs or repeated spaces if that yields a consistent column count,
     otherwise treats each line as a record and regexes out a date/time
     from free text, merging lines that don't contain a date into the
     previous record (handles multi-line pasted listings).

2. **Column mapping** — the app guesses each column's role (Date, Time,
   Title, Location, Description, or Home/Away for schedules) from header
   text and, failing that, from the shape of the values themselves. You
   confirm or correct these in the UI before anything is finalized.
   Home/Away detection has a special path: give it a snippet of your
   team's name and it builds titles like "vs Springfield High (Home)"
   automatically.

3. **Preview** — every extracted event is shown in an editable table
   (checkboxes to include/exclude, inline-editable date/time/title/location)
   so mis-parses can be fixed by hand before export.

4. **`.ics` generation** — builds a spec-compliant iCalendar file by hand
   (RFC 5545): proper `TEXT` escaping, 75-octet line folding, `VALUE=DATE`
   for all-day events, and `DTSTART;TZID=...` using the IANA zone name you
   specify (defaults to the browser's detected zone).

## Project structure

```
src/
  template.html   # page markup + CSS + placeholders for the build step
  app.js          # all application logic (extraction, mapping, ICS export)
scripts/
  build.js        # inlines pdf.js + SheetJS (base64) and app.js into
                   # src/template.html -> dist/calendar-event-extractor.html
test/
  run-tests.js    # Playwright end-to-end tests against the built dist file
  fixtures/       # sample PDF/CSV used by the tests
dist/             # build output (gitignored)
```

### Why a build step, and why base64-inlined libraries?

The distributed file has to work completely offline as a single document —
no CDN, no relative asset files that could go missing. `scripts/build.js`
reads `pdfjs-dist` and `xlsx` (SheetJS) from `node_modules`, base64-encodes
them, and splices them into `src/template.html` as inert
`<script type="text/plain">` blocks that `src/app.js` decodes and loads at
startup via `Blob` URLs. Base64 also sidesteps any risk of a `</script>`
sequence inside a minified library prematurely closing an HTML `<script>`
tag.

pdf.js specifically uses its **legacy classic-script (UMD) build**, not the
modern ES-module build, so both the main library and its worker can run as
plain scripts/`Worker` instances — this is more compatible with being
opened as a local `file://` page across browsers than ES module workers are.

## Testing

```bash
npm run build
npm test
```

`test/run-tests.js` drives the built file in headless Chromium (Playwright)
through the PDF, CSV, and free-text paste paths, and validates the
generated `.ics` output with a real iCalendar parser
([`node-ical`](https://www.npmjs.com/package/node-ical)) rather than just
eyeballing the text — so a regression that produces subtly-invalid ICS
(bad escaping, wrong folding, etc.) gets caught, not just a wrong date.

## Known limitations / good first improvements

- **Free-text paste is best-effort.** When a date/time sits mid-sentence
  ("Picture Day at 5:30 PM, City Park"), removing it can leave an awkward
  leftover ("Picture Day at , City Park"). The structured paths (PDF table,
  Excel/CSV, HTML `<table>`) don't have this problem. A cleaner NLP-ish
  reconstruction of the remainder text would help.
- **Single-column PDF tables only.** The x-position column clustering
  assumes one table reading left-to-right; a genuinely multi-column page
  layout (e.g. a two-column newsletter) will interleave text incorrectly.
- **No recurrence (RRULE) support.** Every event is a one-off `VEVENT`,
  even if the source describes something like "every Tuesday." Detecting
  and emitting `RRULE` would be a nice addition.
- **No OCR.** A scanned (image-only) PDF has no text layer for pdf.js to
  read. Wiring in something like `tesseract.js` would extend coverage to
  scanned flyers.
- **Multi-day events aren't detected.** An event whose time crosses
  midnight, or a date *range* in a single cell ("9/12–9/14"), isn't
  specially handled today.
- **No calendar-API push.** Right now the only output is a downloadable
  `.ics`; direct push to Google/Microsoft Graph APIs (with OAuth) would
  remove the manual import step, at the cost of no longer being a
  zero-backend, fully offline tool.

## License

MIT — see [LICENSE](LICENSE).

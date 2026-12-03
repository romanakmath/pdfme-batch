# pdfme-batch

Turn a CSV into print-ready PDFs from a [pdfme](https://pdfme.com/) template.

One row becomes one PDF. Cell values are copied **exactly as written** — dates, amounts and invoice numbers are not parsed or reformatted. There is no AI in the loop. The same CSV and template always produce the same PDFs.

```bash
npm install
cp config.example.json config.json
node bin/pdfme-batch.js batch examples/invoices.example.csv --dry-run
node bin/pdfme-batch.js batch examples/invoices.example.csv
```

That writes `out/RE-2026-01-15-acme.pdf` and `out/RE-2026-02-01-northwind.pdf`.

## Automatic file names

`--auto-name` (or `"auto_name": true` in `config.json`) names each file from the invoice number:

| Invoice number | File |
| --- | --- |
| `RE-2026-01-15-acme` | `RE-2026-01-15-acme.pdf` |

The number is not rewritten. If it contains a slash or another character that cannot be a single file name, the batch stops instead of guessing a different name. The column defaults to `invoice_number` (`--name-field` to change it).

Without automatic names, add a `filename` column and pass `--no-auto-name`.

An existing PDF is never overwritten unless you pass `--force`.

## Your own template

`config.json` is gitignored. Point it at a template and, if the design lives in a PDF you do not want in git, at that PDF:

```json
{
  "template": "local/invoice.template.json",
  "base_pdf": "/path/to/your-design.pdf",
  "output_dir": "out",
  "auto_name": true,
  "filename_field": "invoice_number",
  "fallback_font": "OpenSans",
  "fonts": {
    "OpenSans": "fonts/OpenSans-Light.ttf",
    "OpenSans-Bold": "fonts/OpenSans-Bold.ttf"
  }
}
```

`base_pdf` is drawn underneath the fields. A filled export can be used as the design: put white `rectangle` schemas (name them `_cover_...` so they are not CSV columns) over the variable slots, then put `text` schemas on top. Static parts — logo, labels, bank block, disclaimer — stay in the PDF and are not in the CSV.

Do not commit the design PDF, real invoices, or `config.json` if those paths are private. `local/` is gitignored for that reason.

List the columns a template expects:

```bash
node bin/pdfme-batch.js fields
```

A line-item invoice can use columns such as `invoice_number`, `invoice_date`, `client_name`, `client_address`, `item_1`, `item_1_description`, `item_1_period`, `item_1_price`, `item_1_total` (and `item_2` …), and `amount_due`. The Item cell can be two lines (`3\nStunden`). The address cell can be several lines separated by `\n`. The tool does not add those line breaks for you, and it does not calculate totals.

CSV rules:

- A column that is not a template field is an error. That is deliberate: a misspelled header must not silently produce a half-blank invoice. Ignore notes with `--skip-columns notes`.
- An empty cell blanks that field. It does not keep sample text stored in the template.
- A literal `\n` in a cell becomes a line break. A real newline inside quotes does too.
- Comma and semicolon delimiters are both accepted (semicolon is sniffed, which is what Excel uses in many European locales). Amounts like `€50,00` are copied unchanged.
- Save the CSV as UTF-8.

## Other commands

```bash
node bin/pdfme-batch.js create --set invoice_number=RE-2026-01-15-acme --set amount_due=€50
node bin/pdfme-batch.js batch invoices.csv --combined print.pdf
node bin/pdfme-batch.js batch invoices.csv --out /path/to/invoices --dry-run
```

`--combined` also writes one multi-page PDF, which is convenient to print. The named files are still written.

## Fonts

`fonts/` contains [Open Sans](https://github.com/googlefonts/opensans) (Light and Bold) under the SIL Open Font License — see `fonts/OFL.txt`. They are optional. A template that sets `fontName` must have a matching entry in `config.json` `fonts`.

## Tests

```bash
npm test
```

Requires Node.js 20 or newer. `pdftotext` (Poppler) is used by the tests to read generated PDFs back.

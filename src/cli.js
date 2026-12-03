import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { findConfigPath, loadConfig } from "./config.js";
import { UsageError, planBatch } from "./plan.js";
import { parseCsv } from "./csv.js";
import { parseMarkdownTable } from "./table.js";
import { loadFonts, readBasePdf, renderPdf } from "./render.js";
import { dataFields } from "./template.js";
import { readOnlyCovers, stripCoveredText } from "./strip.js";
import { alignTemplate } from "./align.js";
import { create as createFont } from "fontkit";
import { filenameFromInvoiceNumber } from "./names.js";
import { unescapeNewlines } from "./csv.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELP = `pdfme-batch — CSV in, one print-ready PDF per row.

Values are copied into the template exactly as written. Nothing is reformatted,
and there is no AI in the loop.

Usage
  pdfme-batch batch invoices.csv [options]
  pdfme-batch batch invoices.md [options]
  pdfme-batch create --set invoice_number=RE-2026-01-15-acme [options]
  pdfme-batch fields [options]
  pdfme-batch strip-base base.clean.pdf [options]
  pdfme-batch align [options]

Options
  --config <file>         default: ./config.json, then the project's config.json
  --template <file>       pdfme template JSON (overrides config)
  --base-pdf <file>       design PDF drawn underneath the fields (overrides config)
  --out <dir>             folder for the created PDFs (overrides config)
  --auto-name             name each file from the invoice number
  --no-auto-name          require a filename column instead
  --name-field <column>   column used by --auto-name (default: invoice_number)
  --skip-columns <list>   comma-separated CSV columns that are not fields
  --skip-done             with a "status" column: skip rows marked done
  --delimiter <char>      CSV delimiter; default is sniffed (, or ;)
  --set field=value       one field, for "create" (repeatable; \\n is a newline)
  --combined <file>       also write one multi-page PDF for printing
  --force                 overwrite an existing PDF with the same name
  --dry-run               show the file names and write nothing
  --help

strip-base
  pdfme-batch strip-base base.clean.pdf [--template t.json] [--base-pdf b.pdf]

  The overlay design keeps the original PDF underneath, so old values stay in
  the file's text layer even though white covers hide them on screen. This
  command deletes the text that lies under the template's readOnly rectangles
  and writes a cleaned copy of the base PDF. Point config.json's base_pdf at
  the cleaned file. Static text (bank details, headings) stays selectable.

align
  pdfme-batch align --base-pdf original.pdf [--out template.json] [--force]

  Moves each text field so the baseline pdfme draws is the baseline of the
  design text under that field. Without --out it only prints the moves.
  --force with no --out writes the template from config back in place.

Automatic names
  With --auto-name, invoice number RE-2026-01-15-acme is written as
  RE-2026-01-15-acme.pdf. The number is not rewritten. A number that contains
  a slash or another character that cannot be a file name is rejected.

Empty cells
  An empty cell blanks that field. It does not keep sample text from the template.
  A literal \\n in a cell becomes a line break (or use a real newline inside quotes).
  In a markdown file, <br> is a line break and \\| is a literal pipe. The first
  table in the markdown file is used.
`;

function readUtf8(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  return buf.toString("utf8");
}

function splitList(value) {
  if (!value) return [];
  return String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseSets(sets) {
  const values = {};
  for (const item of sets || []) {
    const eq = item.indexOf("=");
    if (eq <= 0) throw new UsageError(`--set must be field=value, got ${JSON.stringify(item)}`);
    values[item.slice(0, eq)] = unescapeNewlines(item.slice(eq + 1));
  }
  return values;
}

function loadTemplate(filePath) {
  if (!filePath) throw new UsageError("No template. Pass --template or set \"template\" in config.json");
  if (!fs.existsSync(filePath)) throw new UsageError(`Template was not found at ${filePath}`);
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (e) {
    throw new UsageError(`${filePath} is not valid JSON: ${e.message}`);
  }
}

function fontsUsedBy(template) {
  const names = new Set();
  for (const page of template.schemas || []) {
    for (const schema of page || []) {
      if (schema && schema.fontName) names.add(schema.fontName);
    }
  }
  return [...names];
}

async function writeJobs({ jobs, template, basePdf, fonts, outputDir, force, combined, dryRun }) {
  const planned = jobs.map((job) => ({ ...job, outPath: path.join(outputDir, job.filename) }));
  if (!force) {
    const existing = planned.filter((job) => fs.existsSync(job.outPath));
    if (existing.length && !dryRun) {
      throw new UsageError(
        existing
          .map((job) => `${job.outPath} already exists (row ${job.rowNumber}). Pass --force to overwrite.`)
          .join("\n"),
      );
    }
  }
  if (dryRun) {
    for (const job of planned) {
      const exists = fs.existsSync(job.outPath) ? "  (already exists)" : "";
      console.log(`row ${job.rowNumber}  ${job.filename}${exists}`);
    }
    console.log(`dry-run: ${planned.length} PDF${planned.length === 1 ? "" : "s"}, nothing written`);
    return;
  }
  fs.mkdirSync(outputDir, { recursive: true });
  for (const job of planned) {
    const bytes = await renderPdf({ template, inputs: [job.inputs], basePdf, fonts });
    fs.writeFileSync(job.outPath, bytes);
    console.log(`wrote ${job.outPath}`);
  }
  if (combined) {
    const combinedPath = path.isAbsolute(combined) ? combined : path.join(outputDir, combined);
    const bytes = await renderPdf({
      template,
      inputs: planned.map((job) => job.inputs),
      basePdf,
      fonts,
    });
    fs.writeFileSync(combinedPath, bytes);
    console.log(`wrote ${combinedPath} (${planned.length} page${planned.length === 1 ? "" : "s"})`);
  }
  console.log(`${planned.length} PDF${planned.length === 1 ? "" : "s"} written to ${outputDir}`);
}

async function main(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      config: { type: "string" },
      template: { type: "string" },
      out: { type: "string" },
      "base-pdf": { type: "string" },
      "auto-name": { type: "boolean" },
      "no-auto-name": { type: "boolean" },
      "name-field": { type: "string" },
      "skip-columns": { type: "string" },
      "skip-done": { type: "boolean" },
      delimiter: { type: "string" },
      set: { type: "string", multiple: true },
      combined: { type: "string" },
      force: { type: "boolean" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean" },
    },
  });

  if (values.help || positionals.length === 0) {
    console.log(HELP);
    return;
  }
  const command = positionals[0];
  if (!["batch", "create", "fields", "strip-base", "align"].includes(command)) {
    throw new UsageError(`Unknown command "${command}". Expected batch, create, fields, strip-base, or align.`);
  }

  const cwd = process.cwd();
  const configPath = findConfigPath(values.config, cwd, projectRoot);
  const config = loadConfig(configPath);
  const templatePath = values.template
    ? path.resolve(cwd, values.template)
    : config.template;
  const template = loadTemplate(templatePath);
  const fields = dataFields(template);

  if (command === "fields") {
    if (fields.length === 0) console.log("(template has no data fields)");
    else console.log(fields.join("\n"));
    return;
  }

  if (command === "strip-base") {
    const outPath = positionals[1];
    if (!outPath) throw new UsageError("strip-base needs an output path: pdfme-batch strip-base base.clean.pdf");
    const absOut = path.resolve(cwd, outPath);
    if (fs.existsSync(absOut) && !values.force) {
      throw new UsageError(`${absOut} already exists. Pass --force to overwrite.`);
    }
    const covers = readOnlyCovers(template);
    if (covers.length === 0) {
      throw new UsageError("The template has no readOnly rectangles, so there is nothing to strip against.");
    }
    const source = values["base-pdf"] ? path.resolve(cwd, values["base-pdf"]) : config.base_pdf;
    const result = stripCoveredText(readBasePdf(source), covers);
    fs.writeFileSync(absOut, result.bytes);
    for (const r of result.removed) {
      console.log(`removed ${JSON.stringify(r.text)} (page ${r.page}, x ${r.xPt}, y ${r.yPtTop} from the top)`);
    }
    console.log(`stripped ${result.removed.length} hidden text run${result.removed.length === 1 ? "" : "s"}; wrote ${absOut}`);
    return;
  }

  if (command === "align") {
    const source = values["base-pdf"] ? path.resolve(cwd, values["base-pdf"]) : config.base_pdf;
    if (!source) throw new UsageError("align needs the original design PDF: --base-pdf original.pdf");
    const fontsByName = {};
    for (const name of fontsUsedBy(template)) {
      const file = config.fonts?.[name];
      if (!file) throw new UsageError(`Template uses font "${name}" but config.json has no matching fonts entry.`);
      fontsByName[name] = createFont(fs.readFileSync(file));
    }
    const { template: aligned, changes } = alignTemplate({ template, basePdf: readBasePdf(source), fontsByName });
    if (changes.length === 0) {
      console.log("fields already sit on the design baselines");
      return;
    }
    for (const change of changes) {
      const base = change.baseline == null ? "" : `, ${change.baseline.toFixed(1)} pt from the top`;
      console.log(`${change.name}: y ${change.from.toFixed(3)} -> ${change.to.toFixed(3)} mm (${change.reason}${base})`);
    }
    const outPath = values.out ? path.resolve(cwd, values.out) : null;
    if (!outPath && !values.force) {
      console.log("dry-run: template not written. Pass --out, or --force to update the template in place.");
      return;
    }
    const dest = outPath || templatePath;
    if (dest === templatePath && !values.force) {
      throw new UsageError(`Refusing to overwrite ${templatePath}. Pass --force, or --out to write a copy.`);
    }
    fs.writeFileSync(dest, `${JSON.stringify(aligned, null, 2)}\n`);
    console.log(`wrote ${dest}`);
    return;
  }

  if (values["auto-name"] && values["no-auto-name"]) {
    throw new UsageError("Pass only one of --auto-name and --no-auto-name");
  }
  const autoName = values["no-auto-name"] ? false : values["auto-name"] ? true : Boolean(config.auto_name);
  const filenameField = values["name-field"] || config.filename_field || "invoice_number";
  const skipColumns = [...(config.skip_columns || []), ...splitList(values["skip-columns"])];
  const outputDir = values.out ? path.resolve(cwd, values.out) : config.output_dir || path.resolve(cwd, "out");
  const basePdfPath = values["base-pdf"] ? path.resolve(cwd, values["base-pdf"]) : config.base_pdf;
  const basePdf = readBasePdf(basePdfPath);
  const fonts = loadFonts(config.fonts, config.fallback_font);
  const missingFonts = fontsUsedBy(template).filter((name) => !fonts || !fonts[name]);
  if (missingFonts.length) {
    throw new UsageError(
      `Template uses font ${missingFonts.map((name) => `"${name}"`).join(", ")} but config.json has no matching fonts entry.`,
    );
  }

  let jobs;
  if (command === "create") {
    const inputs = parseSets(values.set);
    const unknown = Object.keys(inputs).filter((k) => !fields.includes(k));
    if (unknown.length) {
      throw new UsageError(
        `--set field ${unknown.map((c) => `"${c}"`).join(", ")} is not in the template. Known fields: ${fields.join(", ")}`,
      );
    }
    for (const name of fields) if (!(name in inputs)) inputs[name] = "";
    if (!autoName) throw new UsageError("create needs --auto-name (or auto_name in config.json) so the PDF has a file name");
    let filename;
    try {
      filename = filenameFromInvoiceNumber(inputs[filenameField] ?? "");
    } catch (e) {
      throw new UsageError(e.message);
    }
    jobs = [{ rowNumber: 1, filename, inputs }];
  } else {
    const csvPath = positionals[1];
    if (!csvPath) throw new UsageError("batch needs a file: pdfme-batch batch invoices.csv");
    const absCsv = path.resolve(cwd, csvPath);
    if (!fs.existsSync(absCsv)) throw new UsageError(`Input file was not found at ${absCsv}`);
    const text = readUtf8(absCsv);
    let table;
    try {
      if (/\.(md|markdown)$/i.test(absCsv)) {
        table = parseMarkdownTable(text);
      } else {
        table = parseCsv(text, values.delimiter);
      }
    } catch (e) {
      throw new UsageError(e.message);
    }
    const plan = planBatch({
      table,
      fieldNames: fields,
      autoName,
      filenameField,
      skipColumns,
      skipDone: Boolean(values["skip-done"]),
    });
    jobs = plan.jobs;
    for (const row of plan.skippedRows) {
      console.log(`skip row ${row.rowNumber}  ${row.invoiceNumber} (done)`);
    }
    if (jobs.length === 0 && plan.skippedRows.length > 0) {
      console.log(`all ${plan.skippedRows.length} row${plan.skippedRows.length === 1 ? "" : "s"} are marked done — nothing to create`);
      return;
    }
  }

  await writeJobs({
    jobs,
    template,
    basePdf,
    fonts,
    outputDir,
    force: Boolean(values.force),
    combined: values.combined,
    dryRun: Boolean(values["dry-run"]),
  });
}

export { main, projectRoot, fontsUsedBy };

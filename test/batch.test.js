import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin/pdfme-batch.js");

function textField(name, x, y, fontName = "OpenSans") {
  return {
    name,
    type: "text",
    content: "SHOULD_NOT_APPEAR",
    position: { x, y },
    width: 160,
    height: 14,
    fontSize: 12,
    fontName,
    textFormat: "plain",
    alignment: "left",
    verticalAlignment: "top",
    lineHeight: 1,
    fontColor: "#000000",
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdfme-batch-"));
  const template = {
    basePdf: { width: 210, height: 297, padding: [10, 10, 10, 10] },
    schemas: [[
      textField("invoice_number", 20, 20),
      textField("invoice_date", 20, 36),
      textField("client_name", 20, 52),
      textField("amount_due", 20, 68, "OpenSans-Bold"),
      textField("note", 20, 84),
    ]],
  };
  fs.writeFileSync(path.join(dir, "template.json"), JSON.stringify(template));
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({
      template: "template.json",
      output_dir: "out",
      auto_name: true,
      filename_field: "invoice_number",
      fallback_font: "OpenSans",
      fonts: {
        OpenSans: path.join(root, "fonts/OpenSans-Light.ttf"),
        "OpenSans-Bold": path.join(root, "fonts/OpenSans-Bold.ttf"),
      },
    }),
  );
  return dir;
}

function run(dir, args) {
  return spawnSync(process.execPath, [bin, ...args, "--config", path.join(dir, "config.json")], {
    cwd: dir,
    encoding: "utf8",
  });
}

function writeCsv(dir, name, text) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return file;
}

test("automatic name is the invoice number plus .pdf, and values are copied exactly", () => {
  const dir = setup();
  const csv = writeCsv(
    dir,
    "invoices.csv",
    [
      "invoice_number,invoice_date,client_name,amount_due,note",
      'RE-2026-01-15-acme,"05 November, 2026",acme gmbh,€50,56\\nStunden',
    ].join("\n"),
  );
  const result = run(dir, ["batch", csv]);
  assert.equal(result.status, 0, result.stderr);
  const pdf = path.join(dir, "out", "RE-2026-01-15-acme.pdf");
  assert.equal(fs.existsSync(pdf), true);
  const text = spawnSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8" }).stdout;
  assert.match(text, /RE-2026-01-15-acme/);
  assert.match(text, /05 November, 2026/);
  assert.match(text, /acme gmbh/);
  assert.match(text, /€50/);
  assert.equal(text.includes("€50.00"), false);
  assert.equal(text.includes("SHOULD_NOT_APPEAR"), false);
  assert.match(text, /56/);
  assert.match(text, /Stunden/);
});

test("semicolon CSV keeps a comma inside an amount", () => {
  const dir = setup();
  const csv = writeCsv(
    dir,
    "invoices.csv",
    ["invoice_number;invoice_date;client_name;amount_due;note", "RE-2026-02-01-acme;01.02.2026;Acme;€50,00;"].join("\n"),
  );
  const result = run(dir, ["batch", csv]);
  assert.equal(result.status, 0, result.stderr);
  const text = spawnSync("pdftotext", [path.join(dir, "out", "RE-2026-02-01-acme.pdf"), "-"], { encoding: "utf8" }).stdout;
  assert.match(text, /€50,00/);
  assert.equal(text.includes("€50.00"), false);
});

test("dry-run prints the file name and writes nothing", () => {
  const dir = setup();
  const csv = writeCsv(dir, "invoices.csv", "invoice_number,client_name\nRE-2026-01-15-acme,Acme\n");
  const result = run(dir, ["batch", csv, "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /row 2  RE-2026-01-15-acme\.pdf/);
  assert.match(result.stdout, /dry-run: 1 PDF, nothing written/);
  assert.equal(fs.existsSync(path.join(dir, "out")), false);
});

test("an unknown column is refused, and --skip-columns allows it", () => {
  const dir = setup();
  const csv = writeCsv(dir, "invoices.csv", "invoice_number,notes\nRE-2026-01-15-acme,internal\n");
  const refused = run(dir, ["batch", csv, "--dry-run"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /"notes"/);
  assert.match(refused.stderr, /invoice_number/);
  const allowed = run(dir, ["batch", csv, "--skip-columns", "notes", "--dry-run"]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /RE-2026-01-15-acme\.pdf/);
});

test("a path-like invoice number is rejected and no file is written outside the output folder", () => {
  const dir = setup();
  const csv = writeCsv(dir, "invoices.csv", "invoice_number,client_name\n../escape,Acme\n");
  const result = run(dir, ["batch", csv]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /path separator/);
  assert.equal(fs.existsSync(path.join(dir, "escape.pdf")), false);
  assert.equal(fs.existsSync(path.join(path.dirname(dir), "escape.pdf")), false);
});

test("duplicate invoice numbers are refused", () => {
  const dir = setup();
  const csv = writeCsv(
    dir,
    "invoices.csv",
    "invoice_number,client_name\nRE-2026-01-15-acme,One\nRE-2026-01-15-acme,Two\n",
  );
  const result = run(dir, ["batch", csv, "--dry-run"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /already used by row 2/);
});

test("an existing PDF is kept unless --force is passed", () => {
  const dir = setup();
  const csv = writeCsv(dir, "invoices.csv", "invoice_number,amount_due\nRE-2026-01-15-acme,€50\n");
  assert.equal(run(dir, ["batch", csv]).status, 0);
  const pdf = path.join(dir, "out", "RE-2026-01-15-acme.pdf");
  const first = fs.readFileSync(pdf);
  const again = run(dir, ["batch", csv]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
  assert.deepEqual(fs.readFileSync(pdf), first);
  const forced = run(dir, ["batch", csv, "--force"]);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(fs.existsSync(pdf), true);
});

test("--no-auto-name uses the filename column and does not rename it from the invoice number", () => {
  const dir = setup();
  const csv = writeCsv(
    dir,
    "invoices.csv",
    "filename,invoice_number,amount_due\ncustom-name,RE-2026-04-01-acme,€50\n",
  );
  const result = run(dir, ["batch", csv, "--no-auto-name"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(dir, "out", "custom-name.pdf")), true);
  assert.equal(fs.existsSync(path.join(dir, "out", "RE-2026-04-01-acme.pdf")), false);
  const text = spawnSync("pdftotext", [path.join(dir, "out", "custom-name.pdf"), "-"], { encoding: "utf8" }).stdout;
  assert.match(text, /RE-2026-04-01-acme/);
});

test("create writes one PDF named from the invoice number", () => {
  const dir = setup();
  const result = run(dir, ["create", "--set", "invoice_number=RE-2026-03-01-acme", "--set", "amount_due=€50"]);
  assert.equal(result.status, 0, result.stderr);
  const text = spawnSync("pdftotext", [path.join(dir, "out", "RE-2026-03-01-acme.pdf"), "-"], { encoding: "utf8" }).stdout;
  assert.match(text, /RE-2026-03-01-acme/);
  assert.match(text, /€50/);
});

test("--skip-done only creates rows that are not marked done", () => {
  const dir = setup();
  const csv = writeCsv(
    dir,
    "invoices.csv",
    "invoice_number,amount_due,status\nRE-2026-01-15-acme,€50,done\nRE-2026-02-01-acme,€60,",
  );
  const result = run(dir, ["batch", csv, "--skip-done"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /skip row 2  RE-2026-01-15-acme \(done\)/);
  assert.equal(fs.existsSync(path.join(dir, "out", "RE-2026-01-15-acme.pdf")), false);
  assert.equal(fs.existsSync(path.join(dir, "out", "RE-2026-02-01-acme.pdf")), true);

  const doneCsv = writeCsv(
    dir,
    "invoices.csv",
    "invoice_number,amount_due,status\nRE-2026-01-15-acme,€50,done\nRE-2026-02-01-acme,€60,done",
  );
  const again = run(dir, ["batch", doneCsv, "--skip-done"]);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /all 2 rows are marked done/);
});

test("a status column is allowed without --skip-columns and ignored without --skip-done", () => {
  const dir = setup();
  const csv = writeCsv(
    dir,
    "invoices.csv",
    "invoice_number,amount_due,status\nRE-2026-01-15-acme,€50,todo\n",
  );
  const result = run(dir, ["batch", csv]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(dir, "out", "RE-2026-01-15-acme.pdf")), true);
});

test("a markdown master file works: <br> line breaks, status column, --skip-done", () => {
  const dir = setup();
  const md = [
    "# Invoices",
    "",
    "| invoice_number | amount_due | note | status |",
    "| --- | --- | --- | --- |",
    "| RE-2026-01-15-acme | €50 | 56<br>Stunden | done |",
    "| RE-2026-02-01-acme | €60 | pipe\\|here | |",
    "",
    "Some prose after the table that must be ignored.",
  ].join("\n");
  const file = writeCsv(dir, "invoices.md", md);
  const result = run(dir, ["batch", file, "--skip-done"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /skip row 3  RE-2026-01-15-acme \(done\)/);
  assert.equal(fs.existsSync(path.join(dir, "out", "RE-2026-01-15-acme.pdf")), false);
  const pdf = path.join(dir, "out", "RE-2026-02-01-acme.pdf");
  assert.equal(fs.existsSync(pdf), true);
  const text = spawnSync("pdftotext", [pdf, "-"], { encoding: "utf8" }).stdout;
  assert.match(text, /pipe\|here/);
  assert.equal(fs.existsSync(path.join(dir, "out", "RE-2026-01-15-acme.pdf")), false);

  // a <br> really is a line break
  const md2 = [
    "| invoice_number | note |",
    "| --- | --- |",
    "| RE-2026-03-01-acme | 3<br>Stunden |",
  ].join("\n");
  const file2 = writeCsv(dir, "invoices2.md", md2);
  const result2 = run(dir, ["batch", file2]);
  assert.equal(result2.status, 0, result2.stderr);
  const text2 = spawnSync("pdftotext", [path.join(dir, "out", "RE-2026-03-01-acme.pdf"), "-"], { encoding: "utf8" }).stdout;
  assert.match(text2, /3/);
  assert.match(text2, /Stunden/);
});

test("a markdown table without a separator row is refused", () => {
  const dir = setup();
  const md = ["| invoice_number |", "| RE-2026-01-15-acme |"].join("\n");
  const file = writeCsv(dir, "broken.md", md);
  const result = run(dir, ["batch", file, "--dry-run"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /separator row/);
});

test("--combined writes one multi-page PDF as well as the named files", () => {
  const dir = setup();
  const csv = writeCsv(
    dir,
    "invoices.csv",
    "invoice_number,amount_due\nRE-2026-01-15-acme,€50\nRE-2026-02-01-acme,€60\n",
  );
  const result = run(dir, ["batch", csv, "--combined", "print.pdf"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(dir, "out", "RE-2026-01-15-acme.pdf")), true);
  assert.equal(fs.existsSync(path.join(dir, "out", "RE-2026-02-01-acme.pdf")), true);
  const text = spawnSync("pdftotext", [path.join(dir, "out", "print.pdf"), "-"], { encoding: "utf8" }).stdout;
  assert.match(text, /RE-2026-01-15-acme/);
  assert.match(text, /RE-2026-02-01-acme/);
});

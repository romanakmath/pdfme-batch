import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin/pdfme-batch.js");

/** Build a tiny classic-layout PDF whose content stream draws two literal texts. */
function buildBasePdf(secret, keep) {
  const content = `q\nBT /F1 12 Tf 60 700 Td (${secret}) Tj ET\nBT /F1 12 Tf 60 600 Td (${keep}) Tj ET\nQ\n`;
  const objects = [
    "1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n",
    "2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n",
    "3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 595.28 841.89]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>\nendobj\n",
    "4 0 obj\n<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>\nendobj\n",
    null, // content object, built below with the real length
  ];
  objects[4] = `5 0 obj\n<</Length ${Buffer.byteLength(content)}>>\nstream\n${content}endstream\nendobj\n`;
  let pdf = "%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n";
  const offsets = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdfme-strip-"));
  // secret text at PDF point (60, 700): top-based y = 841.89 - 700 = 141.9 pt = 50.1 mm
  fs.writeFileSync(path.join(dir, "base.pdf"), buildBasePdf("secretbasevalue", "keepstaticvalue"));
  const cover = {
    name: "_cover_secret",
    type: "rectangle",
    readOnly: true,
    position: { x: 15, y: 46 }, // mm, covers y_top 46..53 mm = 130.3..150.3 pt
    width: 60,
    height: 7,
  };
  const template = { schemas: [[cover]] };
  fs.writeFileSync(path.join(dir, "template.json"), JSON.stringify(template));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ template: "template.json", base_pdf: "base.pdf" }));
  return dir;
}

function run(dir, args) {
  return spawnSync(process.execPath, [bin, ...args, "--config", path.join(dir, "config.json")], {
    cwd: dir,
    encoding: "utf8",
  });
}

function pdfText(file) {
  return spawnSync("pdftotext", [file, "-"], { encoding: "utf8" }).stdout;
}

test("strip-base deletes covered text and keeps the rest selectable", () => {
  const dir = setup();
  const result = run(dir, ["strip-base", "base.clean.pdf"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /removed "secretbasevalue"/);
  assert.match(result.stdout, /stripped 1 hidden text run/);
  assert.doesNotMatch(result.stdout, /keepstaticvalue/); // it must not be touched

  const text = pdfText(path.join(dir, "base.clean.pdf"));
  assert.ok(text, "pdftotext produced no output");
  assert.match(text, /keepstaticvalue/, "static text was removed too — strip went too far");
  assert.doesNotMatch(text, /secretbasevalue/, "covered text survived the strip");

  // the cleaned base still opens as a PDF (pdftotext exit code above) and has the same page box
  const raw = fs.readFileSync(path.join(dir, "base.clean.pdf"), "latin1");
  assert.match(raw, /\/MediaBox\[0 0 595\.28 841\.89\]/);
  assert.match(raw, /startxref\n\d+\n%%EOF\n$/);
});

test("strip-base is refused without --force when the output exists", () => {
  const dir = setup();
  const first = run(dir, ["strip-base", "base.clean.pdf"]);
  assert.equal(first.status, 0, first.stderr);
  const second = run(dir, ["strip-base", "base.clean.pdf"]);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /already exists/);
  const forced = run(dir, ["strip-base", "base.clean.pdf", "--force"]);
  assert.equal(forced.status, 0, forced.stderr);
});

test("an already clean base is refused instead of silently copied", () => {
  const dir = setup();
  const first = run(dir, ["strip-base", "base.clean.pdf"]);
  assert.equal(first.status, 0, first.stderr);
  const again = run(dir, ["strip-base", "base.clean2.pdf", "--base-pdf", "base.clean.pdf"]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already clean/);
});

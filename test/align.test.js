import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin/pdfme-batch.js");

function buildBasePdf() {
  // "Date:" and the old value share a baseline at PDF y=700 (141.89 pt from the top).
  const content = "BT /F1 12 Tf 80 700 Td (Date:) Tj ET\nBT /F1 12 Tf 200 700 Td (OLDVALUE) Tj ET\n";
  const objects = [
    "1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n",
    "2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n",
    "3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 595.28 841.89]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>\nendobj\n",
    "4 0 obj\n<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>\nendobj\n",
    null,
  ];
  objects[4] = `5 0 obj\n<</Length ${Buffer.byteLength(content)}>>\nstream\n${content}endstream\nendobj\n`;
  let pdf = "%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n";
  const offsets = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf);
  pdf += "xref\n0 6\n0000000000 65535 f \n";
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdfme-align-"));
  fs.writeFileSync(path.join(dir, "base.pdf"), buildBasePdf());
  // Box contains the old value's baseline, but position.y is not the one pdfme needs.
  const field = {
    name: "invoice_date",
    type: "text",
    content: "",
    position: { x: 60, y: 47 },
    width: 40,
    height: 14,
    fontSize: 12,
    fontName: "OpenSans",
    alignment: "left",
    verticalAlignment: "top",
    lineHeight: 1,
    characterSpacing: 0,
    fontColor: "#000000",
  };
  fs.writeFileSync(path.join(dir, "template.json"), JSON.stringify({ schemas: [[field]] }));
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({
      template: "template.json",
      base_pdf: "base.pdf",
      output_dir: "out",
      auto_name: false,
      fonts: { OpenSans: path.join(root, "fonts/OpenSans-Light.ttf") },
    }),
  );
  fs.writeFileSync(path.join(dir, "invoices.csv"), "filename,invoice_date\nout.pdf,VALUE\n");
  return dir;
}

function run(dir, args) {
  return spawnSync(process.execPath, [bin, ...args, "--config", path.join(dir, "config.json")], {
    cwd: dir,
    encoding: "utf8",
  });
}

function wordBox(pdf, word) {
  const xml = spawnSync("pdftotext", ["-bbox", pdf, "-"], { encoding: "utf8" }).stdout;
  const found = [];
  for (const m of xml.matchAll(/<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="([^"]+)">([^<]*)<\/word>/g)) {
    if (m[5] === word) found.push({ yMin: Number(m[2]), yMax: Number(m[4]) });
  }
  return found;
}

test("align puts the field on the design baseline, and the rendered text lines up with the label", () => {
  const dir = setup();
  const aligned = run(dir, ["align", "--out", "aligned.json"]);
  assert.equal(aligned.status, 0, aligned.stderr + aligned.stdout);
  assert.match(aligned.stdout, /invoice_date: y 47.000 -> /);
  assert.match(aligned.stdout, /design baseline/);

  const template = JSON.parse(fs.readFileSync(path.join(dir, "aligned.json"), "utf8"));
  const y = template.schemas[0][0].position.y;
  assert.ok(y < 47, `field should move up toward the label, got y=${y}`);

  const rendered = run(dir, ["batch", "invoices.csv", "--template", "aligned.json", "--base-pdf", "base.pdf", "--no-auto-name"]);
  assert.equal(rendered.status, 0, rendered.stderr + rendered.stdout);
  const pdf = path.join(dir, "out", "out.pdf");
  const label = wordBox(pdf, "Date:");
  const value = wordBox(pdf, "VALUE");
  assert.equal(label.length, 1, "label missing from the rendered PDF");
  assert.equal(value.length, 1, "value missing from the rendered PDF");
  const gap = Math.abs(label[0].yMax - value[0].yMax);
  assert.ok(gap < 1.5, `baselines differ by ${gap.toFixed(2)} pt (label yMax ${label[0].yMax}, value yMax ${value[0].yMax})`);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Joined at runtime so this file itself does not contain the forbidden text.
const forbidden = [
  ["edu", "cx"].join(""),
  ["krav", "chenko"].join(""),
  ["Digital", "Cat"].join(""),
  ["My_bus", "inesses"].join(""),
  ["LU39", "4080", "0000", "5359", "9492"].join(""),
  ["BCIR", "LULL"].join(""),
  ["+491", "5224", "924504"].join(""),
  ["Baier", "sdorf"].join(""),
  ["Erlang", "er Straße"].join(""),
  ["Narva", " mnt"].join(""),
];

const skipDir = new Set(["node_modules", "local", "out", ".git"]);
const skipFile = new Set(["config.json", "pdfme-batch-results.csv"]);

function walk(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDir.has(entry.name) || skipFile.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found);
    else if (entry.isFile() && entry.name !== "secrets.test.js") found.push(full);
  }
  return found;
}

test("tracked project files do not contain client or account details", () => {
  const hits = [];
  for (const file of walk(root)) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const secret of forbidden) {
      if (text.includes(secret)) hits.push(`${path.relative(root, file)} contains ${JSON.stringify(secret)}`);
    }
  }
  assert.deepEqual(hits, []);
});

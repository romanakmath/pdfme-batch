/**
 * Markdown table reader. The first table in the file is the data.
 * Cells are trimmed; `\|` is a literal pipe; `<br>` and a literal `\n`
 * become line breaks (the \n part happens later, in planBatch).
 */

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cell = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && s[i + 1] === "|") {
      cell += "|";
      i++;
      continue;
    }
    if (c === "|") {
      cells.push(cell);
      cell = "";
      continue;
    }
    cell += c;
  }
  cells.push(cell);
  return cells.map((c) => c.trim());
}

function isSeparator(cells) {
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}

export function parseMarkdownTable(text) {
  let body = String(text);
  if (body.charCodeAt(0) === 0xfeff) body = body.slice(1);
  body = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = body.split("\n");

  const tableLines = [];
  for (const line of lines) {
    if (line.trim().startsWith("|")) {
      tableLines.push(line);
    } else if (tableLines.length > 0) {
      break; // the table ended
    }
  }
  if (tableLines.length === 0) {
    throw new Error("No markdown table found. Table rows start with |");
  }
  const headers = splitRow(tableLines[0]);
  if (headers.some((h) => h === "")) throw new Error("Markdown table header has an empty column");
  const seen = new Set();
  for (const h of headers) {
    if (seen.has(h)) throw new Error(`Markdown table header has a duplicate column "${h}"`);
    seen.add(h);
  }
  if (tableLines.length < 2 || !isSeparator(splitRow(tableLines[1]))) {
    throw new Error('Markdown table needs a separator row under the header, like | --- | --- |');
  }

  const records = [];
  for (let i = 2; i < tableLines.length; i++) {
    const cells = splitRow(tableLines[i]).map((c) => c.replace(/<br\s*\/?>/gi, "\n"));
    if (cells.every((c) => c === "")) continue;
    const values = {};
    headers.forEach((h, idx) => {
      values[h] = cells[idx] ?? "";
    });
    records.push({ rowNumber: i + 1, values });
  }
  return { headers, records };
}

/**
 * Small RFC 4180 reader. Supports comma and semicolon delimiters, quoted
 * commas/newlines, and the Excel `sep=;` hint. Cell text is returned as written
 * (no number or date parsing).
 */

export function sniffDelimiter(headerLine) {
  const commas = (headerLine.match(/,/g) || []).length;
  const semis = (headerLine.match(/;/g) || []).length;
  return semis > commas ? ";" : ",";
}

export function parseCsv(text, delimiter) {
  let body = String(text);
  if (body.charCodeAt(0) === 0xfeff) body = body.slice(1);
  const sepHint = body.match(/^sep=(.)\r?\n/i);
  if (sepHint) {
    delimiter = delimiter || sepHint[1];
    body = body.slice(sepHint[0].length);
  }
  body = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const firstLine = body.split("\n", 1)[0] ?? "";
  const delim = delimiter || sniffDelimiter(firstLine);
  if (delim.length !== 1) {
    throw new Error(`Delimiter must be a single character, got ${JSON.stringify(delim)}`);
  }

  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inQuotes) {
      if (c === '"') {
        if (body[i + 1] === '"') {
          cell += '"';
          i++;
          continue;
        }
        inQuotes = false;
        continue;
      }
      cell += c;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      continue;
    }
    if (c === delim) {
      row.push(cell);
      cell = "";
      continue;
    }
    if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += c;
  }
  if (inQuotes) throw new Error("CSV has an unterminated quoted field");
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].every((c) => c === "")) rows.pop();
  if (rows.length === 0) throw new Error("CSV is empty");

  const headers = rows[0].map((h) => h.trim());
  if (headers.some((h) => h === "")) throw new Error("CSV header has an empty column name");
  const seen = new Set();
  for (const h of headers) {
    if (seen.has(h)) throw new Error(`CSV header has a duplicate column "${h}"`);
    seen.add(h);
  }

  const records = [];
  for (let r = 1; r < rows.length; r++) {
    const raw = rows[r];
    if (raw.every((c) => c.trim() === "")) continue;
    const values = {};
    headers.forEach((h, i) => {
      values[h] = raw[i] ?? "";
    });
    records.push({ rowNumber: r + 1, values });
  }
  return { delimiter: delim, headers, records };
}

/** A literal \n in a cell becomes a newline. Everything else is unchanged. */
export function unescapeNewlines(value) {
  return String(value).replace(/\\n/g, "\n");
}

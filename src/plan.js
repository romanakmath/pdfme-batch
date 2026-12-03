import { unescapeNewlines } from "./csv.js";
import { filenameFromInvoiceNumber } from "./names.js";

export class UsageError extends Error {
  constructor(messages) {
    const list = Array.isArray(messages) ? messages : [messages];
    super(list.join("\n"));
    this.messages = list;
  }
}

/**
 * Decide output file names and the exact input object for each row.
 * `table` is { headers, records } from parseCsv or parseMarkdownTable.
 * Empty cells become "" so a template's sample content is never printed.
 * Cell text is copied as written, except a literal \n becomes a newline.
 */
export function planBatch({ table, fieldNames, autoName, filenameField, skipColumns, skipDone }) {
  const errors = [];
  if (!table || !Array.isArray(table.records)) throw new UsageError("No table was parsed from the input file");
  const parsed = table;
  if (parsed.records.length === 0) throw new UsageError("The file has no data rows");

  const fields = [...fieldNames];
  const fieldSet = new Set(fields);
  const skip = new Set(skipColumns || []);
  const special = new Set(["filename", "status"]);
  const unknown = parsed.headers.filter((h) => !fieldSet.has(h) && !special.has(h) && !skip.has(h));
  if (unknown.length) {
    errors.push(
      `CSV column ${unknown.map((c) => `"${c}"`).join(", ")} is not a field in the template. ` +
        `Known fields: ${fields.join(", ") || "(none)"}. ` +
        `Extra columns can be ignored with --skip-columns ${unknown.join(",")}`,
    );
  }
  if (autoName && !fieldSet.has(filenameField)) {
    errors.push(
      `Automatic file names use "${filenameField}", but that field is not in the template. ` +
        `Known fields: ${fields.join(", ") || "(none)"}`,
    );
  }
  if (autoName && !parsed.headers.includes(filenameField)) {
    errors.push(`Automatic file names need a "${filenameField}" column in the CSV`);
  }
  if (!autoName && !parsed.headers.includes("filename")) {
    errors.push(
      'Without --auto-name, the CSV needs a "filename" column (or pass --auto-name to name files from the invoice number)',
    );
  }
  if (errors.length) throw new UsageError(errors);

  const pending = [];
  const skippedRows = [];
  if (skipDone && parsed.headers.includes("status")) {
    for (const record of parsed.records) {
      const status = (record.values.status ?? "").trim().toLowerCase();
      if (status === "done") {
        skippedRows.push({
          rowNumber: record.rowNumber,
          invoiceNumber: record.values[filenameField] ?? "",
        });
        continue;
      }
      pending.push(record);
    }
  } else {
    pending.push(...parsed.records);
  }

  const jobs = [];
  const byName = new Map();
  for (const record of pending) {
    const inputs = {};
    for (const name of fields) {
      const raw = record.values[name] ?? "";
      inputs[name] = unescapeNewlines(raw);
    }
    let filename;
    try {
      if (autoName) {
        filename = filenameFromInvoiceNumber(record.values[filenameField] ?? "");
      } else {
        filename = filenameFromInvoiceNumber(record.values.filename ?? "");
      }
    } catch (e) {
      errors.push(`row ${record.rowNumber}: ${e.message}`);
      continue;
    }
    const previous = byName.get(filename);
    if (previous) {
      errors.push(
        `row ${record.rowNumber}: file name "${filename}" is already used by row ${previous}`,
      );
      continue;
    }
    byName.set(filename, record.rowNumber);
    jobs.push({ rowNumber: record.rowNumber, filename, inputs });
  }
  if (errors.length) throw new UsageError(errors);
  return { jobs, skippedRows };
}

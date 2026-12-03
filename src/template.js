/** Data fields the CSV is allowed to fill. Covers and read-only shapes are not fields. */

const NON_INPUT_TYPES = new Set(["rectangle", "ellipse", "line"]);

export function dataFields(template) {
  const names = [];
  const seen = new Set();
  const pages = Array.isArray(template?.schemas) ? template.schemas : [];
  for (const page of pages) {
    if (!Array.isArray(page)) continue;
    for (const schema of page) {
      const name = schema?.name;
      if (!name || seen.has(name)) continue;
      if (String(name).startsWith("_")) continue;
      if (schema.readOnly) continue;
      if (NON_INPUT_TYPES.has(schema.type)) continue;
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

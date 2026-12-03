import fs from "node:fs";
import { generate } from "@pdfme/generator";
import { rectangle, text } from "@pdfme/schemas";

export const PLUGINS = { text, rectangle };

export function loadFonts(fontPaths, fallbackName) {
  if (!fontPaths || Object.keys(fontPaths).length === 0) return undefined;
  const font = {};
  for (const [name, filePath] of Object.entries(fontPaths)) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Font "${name}" was not found at ${filePath}`);
    }
    font[name] = { data: fs.readFileSync(filePath), fallback: false, subset: true };
  }
  const fallback = fallbackName && font[fallbackName] ? fallbackName : Object.keys(font)[0];
  font[fallback].fallback = true;
  return font;
}

export function readBasePdf(filePath) {
  if (!filePath) return undefined;
  if (!fs.existsSync(filePath)) throw new Error(`Base PDF was not found at ${filePath}`);
  return new Uint8Array(fs.readFileSync(filePath));
}

/** One PDF. `inputs` is one object per page (usually a single invoice). */
export async function renderPdf({ template, inputs, basePdf, fonts }) {
  const next = {
    ...template,
    schemas: template.schemas,
    basePdf: basePdf ?? template.basePdf,
  };
  const bytes = await generate({
    template: next,
    inputs,
    plugins: PLUGINS,
    options: fonts ? { font: fonts } : {},
  });
  return Buffer.from(bytes);
}

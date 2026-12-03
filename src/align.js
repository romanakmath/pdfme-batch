/**
 * Place overlay fields on the baseline of the design text they replace.
 *
 * pdfme's top alignment does not put the glyph top at position.y. It puts the
 * baseline at position.y + fontAscent (+ half the extra line height). A field
 * whose position.y was copied from the old glyph top therefore prints below
 * the label next to it. This inverts that formula: the field moves so the
 * baseline pdfme will draw equals the baseline already in the design PDF.
 * There is no fudge factor.
 */

import { listTextRuns } from "./strip.js";

const MM_TO_PT = 2.834645669291339; // pdfme's mm2pt ratio
const BOX_TOLERANCE_PT = 2;

/** Same expression as @pdfme/schemas heightOfFontAtSize. */
export function heightOfFontAtSize(font, fontSize) {
  const { ascent, descent, bbox, unitsPerEm } = font;
  const scale = 1000 / unitsPerEm;
  const height = ((ascent || bbox.maxY) * scale - (descent || bbox.minY) * scale) - (Math.abs(descent * scale) || 0);
  return (height / 1000) * fontSize;
}

/**
 * How far below position.y (in pt) pdfme puts the first baseline,
 * for verticalAlignment "top".
 */
export function baselineOffsetPt(font, fontSize, lineHeight, paddingTopMm = 0) {
  const half = !lineHeight ? 0 : ((lineHeight - 1) * fontSize) / 2;
  return paddingTopMm * MM_TO_PT + heightOfFontAtSize(font, fontSize) + half;
}

function fieldBox(schema) {
  const x0 = schema.position.x * MM_TO_PT - BOX_TOLERANCE_PT;
  const y0 = schema.position.y * MM_TO_PT - BOX_TOLERANCE_PT;
  return {
    x0,
    x1: x0 + schema.width * MM_TO_PT + 2 * BOX_TOLERANCE_PT,
    y0,
    y1: y0 + schema.height * MM_TO_PT + 2 * BOX_TOLERANCE_PT,
  };
}

function runsInside(runs, schema) {
  const box = fieldBox(schema);
  return runs.filter(
    (run) => run.xPt >= box.x0 && run.xPt <= box.x1 && run.baselineFromTopPt >= box.y0 && run.baselineFromTopPt <= box.y1,
  );
}

function groupKey(schema) {
  return [schema.fontName, schema.fontSize, schema.lineHeight ?? 1, schema.verticalAlignment ?? "top"].join("|");
}

/**
 * Returns a new template (input is not mutated) and the list of changes.
 * `fontsByName` maps a template fontName to a fontkit font.
 * A field with no design text under it keeps the shift of a sibling with the
 * same font, size and line height, so empty rows stay on the same grid.
 */
export function alignTemplate({ template, basePdf, fontsByName }) {
  const runs = listTextRuns(basePdf);
  const next = structuredClone(template);
  const changes = [];
  const pending = [];

  for (let pageIndex = 0; pageIndex < (next.schemas || []).length; pageIndex++) {
    const page = next.schemas[pageIndex];
    if (!Array.isArray(page)) continue;
    const pageRuns = runs.filter((run) => run.page === pageIndex + 1);
    for (const schema of page) {
      if (!schema || schema.type !== "text" || !schema.position || schema.readOnly) continue;
      if (schema.verticalAlignment && schema.verticalAlignment !== "top") {
        pending.push({ schema, reason: "only top alignment is derived" });
        continue;
      }
      const font = fontsByName[schema.fontName];
      if (!font) throw new Error(`Template field "${schema.name}" uses font "${schema.fontName}", which was not loaded`);
      const inside = runsInside(pageRuns, schema);
      if (inside.length === 0) {
        pending.push({ schema });
        continue;
      }
      // First line of a multiline field is the topmost baseline.
      const baseline = Math.min(...inside.map((run) => run.baselineFromTopPt));
      const offset = baselineOffsetPt(font, schema.fontSize, schema.lineHeight ?? 1, schema.padding?.top || 0);
      const to = (baseline - offset) / MM_TO_PT;
      changes.push(apply(schema, to, baseline, "design baseline"));
    }
  }

  const deltas = new Map();
  for (const change of changes) {
    if (!change) continue;
    const key = change.group;
    const list = deltas.get(key) || [];
    list.push(change.to - change.from);
    deltas.set(key, list);
  }
  for (const item of pending) {
    const key = groupKey(item.schema);
    const list = deltas.get(key);
    if (!list || list.length === 0) continue;
    const sorted = [...list].sort((a, b) => a - b);
    const delta = sorted[Math.floor(sorted.length / 2)];
    const to = item.schema.position.y + delta;
    changes.push(apply(item.schema, to, null, "same shift as a sibling field"));
  }
  return { template: next, changes: changes.filter(Boolean) };
}

function apply(schema, to, baseline, reason) {
  const from = schema.position.y;
  if (Math.abs(to - from) < 0.005) return null;
  schema.position = { ...schema.position, y: round(to) };
  return { name: schema.name, from, to: schema.position.y, baseline, reason, group: groupKey(schema) };
}

function round(mm) {
  return Math.round(mm * 1000) / 1000;
}

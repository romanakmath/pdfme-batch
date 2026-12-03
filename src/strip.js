/**
 * Remove the hidden original text that sits under a template's readOnly
 * rectangle covers ("_cover_*"), so copy-paste and text extraction no longer
 * see old values that are merely painted over.
 *
 * How it works: content streams are tokenized, every BT..ET text block's run
 * origin is mapped into page coordinates (tracking q/Q/cm and Tm/Td), and a
 * block is deleted when its origin falls inside a cover rectangle. Everything
 * else in the file is kept byte-identical; only the affected content streams
 * are recompressed and the xref table is rebuilt.
 */

import zlib from "node:zlib";

const MM_TO_PT = 2.834645669291339; // same ratio pdfme uses (mm2pt)
const TOLERANCE_PT = 3;

/* ---------- small helpers ---------- */

function mulMatrix(m, n) {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function applyMatrix(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

const IDENTITY = [1, 0, 0, 1, 0, 0];

/* ---------- low-level PDF scan ---------- */

function parseObjects(rawStr) {
  const objects = new Map(); // num -> { num, gen, start, end, dict, hasStream, streamStart, streamLength }
  const header = /(\d+)\s+(\d+)\s+obj\b/g;
  let match;
  while ((match = header.exec(rawStr)) !== null) {
    const num = Number(match[1]);
    const gen = Number(match[2]);
    if (objects.has(num)) continue;
    const dictStart = match.index + match[0].length;
    const streamIdx = rawStr.indexOf("stream", dictStart);
    const endObjIdx = rawStr.indexOf("endobj", dictStart);
    if (endObjIdx === -1) break;
    if (streamIdx === -1 || streamIdx > endObjIdx) {
      objects.set(num, {
        num,
        gen,
        start: match.index,
        end: endObjIdx + "endobj".length,
        dict: rawStr.slice(dictStart, endObjIdx),
        hasStream: false,
      });
      continue;
    }
    const dict = rawStr.slice(dictStart, streamIdx);
    let streamStart = streamIdx + "stream".length;
    if (rawStr[streamStart] === "\r") streamStart++;
    if (rawStr[streamStart] === "\n") streamStart++;
    const lengthMatch = /\/Length\s+(\d+)(?:\s+0\s+R)?/.exec(dict);
    let streamEnd;
    if (lengthMatch) {
      streamEnd = streamStart + Number(lengthMatch[1]);
    } else {
      streamEnd = rawStr.indexOf("endstream", streamStart);
      while (rawStr[streamEnd - 1] === "\n" || rawStr[streamEnd - 1] === "\r") streamEnd--;
    }
    objects.set(num, {
      num,
      gen,
      start: match.index,
      end: endObjIdx + "endobj".length,
      dict,
      hasStream: true,
      streamStart,
      streamLength: streamEnd - streamStart,
    });
  }
  return objects;
}

function inflateStream(raw, objects, num) {
  const obj = objects.get(num);
  const bytes = raw.subarray(obj.streamStart, obj.streamStart + obj.streamLength);
  if (obj.dict.includes("FlateDecode")) return zlib.inflateSync(bytes);
  return Buffer.from(bytes);
}

function parseXref(rawStr) {
  const trailerIdx = rawStr.indexOf("trailer");
  const xrefIdx = rawStr.lastIndexOf("xref", trailerIdx);
  const xrefText = rawStr.slice(xrefIdx, trailerIdx);
  const entries = new Map(); // num -> { gen, free }
  const subsection = /(\d+)\s+(\d+)\s+((?:\d{10}\s+\d{5}\s+[nf]\s*\n)+)/g;
  let m;
  while ((m = subsection.exec(xrefText)) !== null) {
    let first = Number(m[1]);
    const entry = /(\d{10})\s+(\d{5})\s+([nf])\s*\n/g;
    let e;
    while ((e = entry.exec(m[3])) !== null) {
      entries.set(first, { gen: Number(e[2]), free: e[3] === "f" });
      first++;
    }
  }
  const trailerDict = rawStr.slice(trailerIdx + "trailer".length, rawStr.indexOf("startxref", trailerIdx));
  return { xrefIdx, trailerIdx, entries, trailerDict };
}

/* ---------- fonts and ToUnicode ---------- */

function parseCMapStream(bytes) {
  const map = new Map();
  const text = bytes.toString("latin1");
  const hexBytes = (s) => Buffer.from(s.replace(/\s+/g, ""), "hex");
  const decodeUtf16be = (b) => {
    let out = "";
    for (let i = 0; i + 1 < b.length; i += 2) {
      const code = b.readUInt16BE(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 3 < b.length) {
        const low = b.readUInt16BE(i + 2);
        if (low >= 0xdc00 && low <= 0xdfff) {
          out += String.fromCharCode(0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00));
          i += 2;
          continue;
        }
      }
      out += String.fromCharCode(code);
    }
    return out;
  };
  for (const m of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const e of m[1].matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>/g)) {
      const src = parseInt(e[1].replace(/\s+/g, ""), 16);
      map.set(src, decodeUtf16be(hexBytes(e[2])));
    }
  }
  for (const m of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const e of m[1].matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*(<[^>]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(e[1].replace(/\s+/g, ""), 16);
      const hi = parseInt(e[2].replace(/\s+/g, ""), 16);
      const width = e[1].replace(/\s+/g, "").length;
      const dst = e[3];
      if (dst.startsWith("<")) {
        const start = parseInt(dst.slice(1, -1).replace(/\s+/g, ""), 16);
        for (let c = lo; c <= hi; c++) {
          map.set(c, decodeUtf16be(hexBytes((start + (c - lo)).toString(16).padStart(width, "0"))));
        }
      } else {
        const list = [...dst.matchAll(/<([0-9A-Fa-f\s]+)>/g)].map((x) => decodeUtf16be(hexBytes(x[1])));
        for (let c = lo; c <= hi && c - lo < list.length; c++) map.set(c, list[c - lo]);
      }
    }
  }
  return map;
}

function pageFontMaps(rawStr, raw, objects) {
  // For each page: { contents: [objNums], fonts: Map(name -> cmap Map | null), height }
  const pages = [];
  for (const obj of objects.values()) {
    if (!/<\/Type\s*\/Page(?![a-zA-Z])/.test(obj.dict)) continue;
    const contents = [];
    const contentsRef = /\/Contents\s+(\d+)\s+0\s+R/.exec(obj.dict);
    const contentsArray = /\/Contents\s*\[([^\]]*)\]/.exec(obj.dict);
    if (contentsRef) contents.push(Number(contentsRef[1]));
    else if (contentsArray) for (const m of contentsArray[1].matchAll(/(\d+)\s+0\s+R/g)) contents.push(Number(m[1]));
    if (contents.length === 0) continue;

    let resDict = obj.dict;
    const resRef = /\/Resources\s+(\d+)\s+0\s+R/.exec(obj.dict);
    if (resRef && objects.has(Number(resRef[1]))) resDict = objects.get(Number(resRef[1])).dict;
    const fontRefs = new Map();
    const inline = /\/Font\s*<<([\s\S]*?)>>/.exec(resDict);
    if (inline) {
      for (const m of inline[1].matchAll(/\/(\S+)\s+(\d+)\s+0\s+R/g)) fontRefs.set(m[1], Number(m[2]));
    } else {
      const ref = /\/Font\s+(\d+)\s+0\s+R/.exec(resDict);
      if (ref && objects.has(Number(ref[1]))) {
        for (const m of objects.get(Number(ref[1])).dict.matchAll(/\/(\S+)\s+(\d+)\s+0\s+R/g)) fontRefs.set(m[1], Number(m[2]));
      }
    }
    const fonts = new Map();
    for (const [name, num] of fontRefs) {
      const fontObj = objects.get(num);
      if (!fontObj) continue;
      const toUnicode = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(fontObj.dict);
      fonts.set(
        name,
        toUnicode && objects.has(Number(toUnicode[1]))
          ? parseCMapStream(inflateStream(raw, objects, Number(toUnicode[1])))
          : null,
      );
    }
    const mediaBox = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(obj.dict);
    const height = mediaBox ? Number(mediaBox[4]) - Number(mediaBox[2]) : null;
    pages.push({ contents, fonts, height });
  }
  return pages;
}

/* ---------- content stream tokenizer + interpreter ---------- */

function tokenize(content) {
  const tokens = [];
  let i = 0;
  const n = content.length;
  while (i < n) {
    const c = content[i];
    if (c === 0x20 || c === 0x09 || c === 0x0d || c === 0x0a || c === 0x00 || c === 0x0c) {
      i++;
      continue;
    }
    if (c === 0x25) {
      while (i < n && content[i] !== 0x0a && content[i] !== 0x0d) i++;
      continue;
    }
    if (c === 0x28) {
      // ( ... ) literal string with escapes
      let depth = 1;
      let j = i + 1;
      const buf = [];
      while (j < n && depth > 0) {
        const ch = content[j];
        if (ch === 0x5c) {
          const next = content[j + 1];
          if (next === 0x6e) { buf.push(0x0a); j += 2; continue; }
          if (next === 0x72) { buf.push(0x0d); j += 2; continue; }
          if (next === 0x74) { buf.push(0x09); j += 2; continue; }
          if (next === 0x62) { buf.push(0x08); j += 2; continue; }
          if (next === 0x66) { buf.push(0x0c); j += 2; continue; }
          if (next === 0x28 || next === 0x29 || next === 0x5c) { buf.push(next); j += 2; continue; }
          const oct = content.slice(j + 1, j + 4).toString("latin1").match(/^([0-7]{1,3})/);
          if (oct) { buf.push(parseInt(oct[1], 8)); j += 1 + oct[1].length; continue; }
          j += 2;
          continue;
        }
        if (ch === 0x28) depth++;
        else if (ch === 0x29) {
          depth--;
          if (depth === 0) break;
        }
        buf.push(ch);
        j++;
      }
      tokens.push({ kind: "string", value: Buffer.from(buf), start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (c === 0x3c) {
      if (content[i + 1] === 0x3c) {
        const j = content.indexOf(">>", i);
        const end = j === -1 ? n : j + 2;
        tokens.push({ kind: "skip", value: null, start: i, end });
        i = end;
        continue;
      }
      const j = content.indexOf(0x3e, i);
      let hexText = content.slice(i + 1, j).toString("latin1").replace(/\s+/g, "");
      if (hexText.length % 2) hexText += "0";
      tokens.push({ kind: "string", value: Buffer.from(hexText, "hex"), start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (c === 0x2f) {
      const m = content.slice(i, i + 128).toString("latin1").match(/^\/[^\s/[\]<>(){}%]*/);
      tokens.push({ kind: "name", value: m[0].slice(1), start: i, end: i + m[0].length });
      i += m[0].length;
      continue;
    }
    if (c === 0x5b || c === 0x5d) {
      tokens.push({ kind: "mark", value: String.fromCharCode(c), start: i, end: i + 1 });
      i++;
      continue;
    }
    const m = content.slice(i, i + 64).toString("latin1").match(/^[^\s/[\]<>(){}%]+/);
    tokens.push({ kind: "tok", value: m[0], start: i, end: i + m[0].length });
    i += m[0].length;
  }
  return tokens;
}

function decodeRuns(pending, cmap) {
  let text = "";
  for (const item of pending) {
    if (item.kind !== "string") continue;
    if (!cmap) {
      text += item.value.toString("latin1");
    } else {
      for (let i = 0; i + 1 < item.value.length; i += 2) {
        text += cmap.get(item.value.readUInt16BE(i)) ?? "\uFFFD";
      }
    }
  }
  return text;
}

function findTextBlocks(content, fonts) {
  const tokens = tokenize(content);
  const blocks = [];
  let ctm = IDENTITY;
  const stack = [];
  let tm = IDENTITY;
  let fontName = null;
  let current = null;
  let pending = [];

  for (const token of tokens) {
    if (token.kind !== "tok") {
      pending.push(token);
      continue;
    }
    if (Number.isFinite(parseFloat(token.value)) && /^[.+\-\d]/.test(token.value)) {
      pending.push({ kind: "num", value: token.value, start: token.start, end: token.end });
      continue;
    }
    const op = token.value;
    if (op === "q") {
      stack.push(ctm);
    } else if (op === "Q") {
      if (stack.length) ctm = stack.pop();
    } else if (op === "cm") {
      const nums = pending.filter((p) => p.kind === "num").map((p) => parseFloat(p.value));
      if (nums.length >= 6) ctm = mulMatrix(ctm, nums.slice(-6));
    } else if (op === "BT") {
      current = { start: token.start, end: null, runs: [] };
      tm = IDENTITY;
    } else if (op === "Tf") {
      const names = pending.filter((p) => p.kind === "name");
      if (names.length) fontName = names[names.length - 1].value;
    } else if (op === "Tm") {
      const nums = pending.filter((p) => p.kind === "num").map((p) => parseFloat(p.value));
      if (nums.length >= 6) tm = nums.slice(-6);
    } else if (op === "Td" || op === "TD") {
      const nums = pending.filter((p) => p.kind === "num").map((p) => parseFloat(p.value));
      if (nums.length >= 2) tm = mulMatrix([1, 0, 0, 1, nums[nums.length - 2], nums[nums.length - 1]], tm);
    } else if (op === "T*") {
      tm = mulMatrix([1, 0, 0, 1, 0, 0], tm);
    } else if (op === "Tj" || op === "TJ" || op === "'" || op === '"') {
      if (current) {
        const [ox, oy] = applyMatrix(ctm, tm[4], tm[5]);
        current.runs.push({ x: ox, y: oy, text: decodeRuns(pending, fontName !== null ? fonts.get(fontName) ?? null : null) });
      }
    } else if (op === "ET") {
      if (current) {
        current.end = token.end;
        blocks.push(current);
        current = null;
      }
    }
    pending = [];
  }
  return blocks;
}

/* ---------- public API ---------- */

/** Every text run in the PDF: origin in page points, baseline measured from the top. */
export function listTextRuns(basePdf) {
  const raw = Buffer.from(basePdf);
  const rawStr = raw.toString("latin1");
  if (rawStr.includes("/ObjStm")) {
    throw new Error("This PDF stores objects in object streams, which this tool cannot read yet");
  }
  const objects = parseObjects(rawStr);
  const pages = pageFontMaps(rawStr, raw, objects);
  const runs = [];
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    if (!page.height) continue;
    for (const contentNum of page.contents) {
      if (!objects.has(contentNum) || !objects.get(contentNum).hasStream) continue;
      let content;
      try {
        content = inflateStream(raw, objects, contentNum);
      } catch {
        continue;
      }
      if (!content.includes("BT")) continue;
      for (const block of findTextBlocks(content, page.fonts)) {
        for (const run of block.runs) {
          runs.push({
            page: pageIndex + 1,
            xPt: run.x,
            baselineFromTopPt: page.height - run.y,
            text: run.text,
          });
        }
      }
    }
  }
  return runs;
}


/** readOnly rectangles from a pdfme template, in pdfme mm coordinates. */
export function readOnlyCovers(template) {
  const covers = [];
  const pages = Array.isArray(template?.schemas) ? template.schemas : [];
  for (const page of pages) {
    if (!Array.isArray(page)) continue;
    for (const schema of page) {
      if (!schema || schema.readOnly !== true || schema.type !== "rectangle") continue;
      const position = schema.position ?? (schema.x != null ? { x: schema.x, y: schema.y } : null);
      if (!position || schema.width == null || schema.height == null) continue;
      covers.push({ name: schema.name ?? "_cover", position, width: schema.width, height: schema.height });
    }
  }
  return covers;
}

/**
 * Delete every text block whose origin lies inside one of the covers.
 * `covers` use pdfme schema coordinates (mm, top-left origin).
 * Returns { bytes, removed } where removed is [{ page, xPt, yPtTop, text }].
 */
export function stripCoveredText(basePdf, covers) {
  if (!covers || covers.length === 0) throw new Error("No cover rectangles were given");
  const raw = Buffer.from(basePdf);
  const rawStr = raw.toString("latin1"); // 1 byte <-> 1 char, offset-preserving
  if (rawStr.includes("/ObjStm")) {
    throw new Error("This PDF stores objects in object streams, which this tool cannot rewrite yet");
  }
  const objects = parseObjects(rawStr);
  const pages = pageFontMaps(rawStr, raw, objects);
  const removed = [];
  const rebuilt = new Map(); // objNum -> { num, gen, dict, payload }

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    const height = page.height;
    if (!height) continue;
    const regions = covers.map((cover) => ({
      x0: cover.position.x * MM_TO_PT - TOLERANCE_PT,
      x1: cover.position.x * MM_TO_PT + cover.width * MM_TO_PT + TOLERANCE_PT,
      yBottom: height - (cover.position.y + cover.height) * MM_TO_PT - TOLERANCE_PT,
      yTop: height - cover.position.y * MM_TO_PT + TOLERANCE_PT,
    }));
    for (const contentNum of page.contents) {
      if (!objects.has(contentNum)) continue;
      const obj = objects.get(contentNum);
      if (!obj.hasStream) continue;
      let content;
      try {
        content = inflateStream(raw, objects, contentNum);
      } catch {
        continue; // not inflateable — leave it alone
      }
      if (!content.includes("BT")) continue;
      const blocks = findTextBlocks(content, page.fonts);
      const spans = [];
      for (const block of blocks) {
        const hit = block.runs.some((run) =>
          regions.some((r) => run.x >= r.x0 && run.x <= r.x1 && run.y >= r.yBottom && run.y <= r.yTop),
        );
        if (!hit) continue;
        spans.push([block.start, block.end]);
        for (const run of block.runs) {
          removed.push({
            page: pageIndex + 1,
            xPt: Math.round(run.x * 10) / 10,
            yPtTop: Math.round((height - run.y) * 10) / 10,
            text: run.text,
          });
        }
      }
      if (spans.length === 0) continue;
      spans.sort((a, b) => a[0] - b[0]);
      const parts = [];
      let cursor = 0;
      for (const [start, end] of spans) {
        parts.push(content.subarray(cursor, start));
        cursor = Math.max(cursor, end);
      }
      parts.push(content.subarray(cursor));
      const joined = Buffer.concat(parts);
      const payload = obj.dict.includes("FlateDecode") ? zlib.deflateSync(joined) : joined;
      const dict = obj.dict.replace(/\/Length\s+\d+(\s+0\s+R)?/, `/Length ${payload.length}`);
      rebuilt.set(contentNum, { num: obj.num, gen: obj.gen, dict, payload });
    }
  }

  if (removed.length === 0) {
    throw new Error("No text was found under the cover rectangles — the base PDF looks already clean");
  }

  // --- rebuild the file with fresh offsets ---
  const { xrefIdx, entries, trailerDict } = parseXref(rawStr);
  const ordered = [...objects.values()].sort((a, b) => a.start - b.start);
  const pieces = [raw.subarray(0, ordered[0].start)];
  let position = ordered[0].start;
  const offsets = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const obj = ordered[i];
    offsets.set(obj.num, position);
    let bytes;
    if (rebuilt.has(obj.num)) {
      const r = rebuilt.get(obj.num);
      bytes = Buffer.concat([
        Buffer.from(`${r.num} ${r.gen} obj\n${r.dict}stream\n`, "latin1"),
        r.payload,
        Buffer.from("\nendstream\nendobj\n", "latin1"),
      ]);
    } else {
      const nextStart = i + 1 < ordered.length ? ordered[i + 1].start : xrefIdx;
      bytes = raw.subarray(obj.start, nextStart);
    }
    pieces.push(bytes);
    position += bytes.length;
  }
  const xrefStart = position;
  const nums = [...entries.keys()].sort((a, b) => a - b);
  let xref = `xref\n0 ${nums.length}\n`;
  for (const num of nums) {
    const entry = entries.get(num);
    if (entry.free || !offsets.has(num)) {
      xref += "0000000000 65535 f \n";
    } else {
      xref += `${String(offsets.get(num)).padStart(10, "0")} ${String(entry.gen).padStart(5, "0")} n \n`;
    }
  }
  pieces.push(Buffer.from(`${xref}trailer${trailerDict}startxref\n${xrefStart}\n%%EOF\n`, "latin1"));
  return { bytes: Buffer.concat(pieces), removed };
}

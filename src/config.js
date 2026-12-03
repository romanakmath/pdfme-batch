import fs from "node:fs";
import path from "node:path";

function resolveFrom(dir, value) {
  if (!value) return value;
  return path.isAbsolute(value) ? value : path.resolve(dir, value);
}

export function loadConfig(configPath) {
  if (!configPath) return { path: null };
  const abs = path.resolve(configPath);
  if (!fs.existsSync(abs)) throw new Error(`Config file was not found at ${abs}`);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch (e) {
    throw new Error(`${abs} is not valid JSON: ${e.message}`);
  }
  const dir = path.dirname(abs);
  const fonts = raw.fonts
    ? Object.fromEntries(Object.entries(raw.fonts).map(([name, file]) => [name, resolveFrom(dir, file)]))
    : undefined;
  return {
    path: abs,
    template: resolveFrom(dir, raw.template),
    base_pdf: resolveFrom(dir, raw.base_pdf),
    output_dir: resolveFrom(dir, raw.output_dir),
    auto_name: Boolean(raw.auto_name),
    filename_field: raw.filename_field || "invoice_number",
    fallback_font: raw.fallback_font,
    skip_columns: raw.skip_columns || [],
    fonts,
  };
}

/** --config, else ./config.json, else the copy next to this project. */
export function findConfigPath(explicit, cwd, projectRoot) {
  if (explicit) return path.resolve(cwd, explicit);
  const inCwd = path.join(cwd, "config.json");
  if (fs.existsSync(inCwd)) return inCwd;
  const inProject = path.join(projectRoot, "config.json");
  if (fs.existsSync(inProject)) return inProject;
  return null;
}

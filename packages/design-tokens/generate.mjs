// Genera los tokens de marca para web (CSS) e iOS (SwiftUI).
// Fuente única: tokens.json (copia de /workspace/marca/final/tokens.json).
// Uso: node packages/design-tokens/generate.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = JSON.parse(readFileSync(join(here, "tokens.json"), "utf8"));
const outDir = join(here, "generated");
const NOTE = "Generado por packages/design-tokens/generate.mjs. No editar a mano.";
const HEX = /^#[0-9A-Fa-f]{6}$/;

for (const theme of ["claro", "oscuro", "buckme"]) {
  if (!source.temas.includes(theme)) throw new Error(`tokens.json no define el tema ${theme}.`);
}

function assertHex(value, where) {
  if (typeof value !== "string" || !HEX.test(value)) {
    throw new Error(`Color inválido en ${where}: ${JSON.stringify(value)}`);
  }
  return value;
}

function normalize(value, where) {
  return Array.isArray(value)
    ? value.map((item) => assertHex(item, where))
    : assertHex(value, where);
}

// Tokens de un tema como Map clave -> color (o lista de colores).
// Los extras de buckme solo existen en ese tema.
function themeTokens(theme) {
  const map = new Map();
  for (const [key, values] of Object.entries(source.tokens)) {
    if (!(theme in values)) throw new Error(`Falta el tema ${theme} en ${key}.`);
    map.set(key, normalize(values[theme], `${key}/${theme}`));
  }
  if (theme === "buckme") {
    for (const [key, value] of Object.entries(source.buckme.extras)) {
      map.set(key, normalize(value, `buckme/${key}`));
    }
  }
  return map;
}

// ---------- CSS ----------

const cssName = (key) => `--lino-${key.replaceAll("/", "-")}`;

function cssDeclarations(map) {
  const lines = [];
  for (const [key, value] of map) {
    if (Array.isArray(value)) {
      value.forEach((color, i) => lines.push(`  ${cssName(key)}-${i + 1}: ${color};`));
    } else {
      lines.push(`  ${cssName(key)}: ${value};`);
    }
  }
  return lines;
}

// claro y oscuro no tienen radios ni tipografía en la marca: estos son defaults propios.
const LAYOUT_DEFAULT = [
  "  --lino-radius-card: 12px;",
  "  --lino-radius-button: 10px;",
  '  --lino-font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;',
];

const { tarjeta, boton } = source.buckme.radios;
if (boton !== "píldora") throw new Error(`Radio de botón de buckme inesperado: ${boton}`);
// "22-28" se toma por su límite inferior.
const buckmeCardRadius = Number.parseInt(tarjeta, 10);
if (!Number.isFinite(buckmeCardRadius)) throw new Error(`Radio de tarjeta inválido: ${tarjeta}`);

const LAYOUT_BUCKME = [
  `  --lino-radius-card: ${buckmeCardRadius}px;`,
  "  --lino-radius-button: 999px;",
  '  --lino-font-family: "Nunito", ui-rounded, system-ui, sans-serif;',
];

function cssBlock(selector, scheme, declarations) {
  return [`${selector} {`, `  color-scheme: ${scheme};`, ...declarations, "}"].join("\n");
}

const css = [
  `/* ${NOTE} Fuente: tokens.json */`,
  cssBlock(':root,\n[data-theme="claro"]', "light", [
    ...cssDeclarations(themeTokens("claro")),
    ...LAYOUT_DEFAULT,
  ]),
  cssBlock('[data-theme="oscuro"]', "dark", [
    ...cssDeclarations(themeTokens("oscuro")),
    ...LAYOUT_DEFAULT,
  ]),
  cssBlock('[data-theme="buckme"]', "light", [
    ...cssDeclarations(themeTokens("buckme")),
    ...LAYOUT_BUCKME,
  ]),
].join("\n\n") + "\n";

// ---------- SwiftUI ----------

const camel = (key) =>
  key
    .split(/[/-]/)
    .map((part, i) => (i === 0 ? part : part[0].toUpperCase() + part.slice(1)))
    .join("");

function swiftColor(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff].map((c) => `${c} / 255.0`);
  return `Color(red: ${r}, green: ${g}, blue: ${b})`;
}

function swiftTheme(theme, name) {
  const lines = [];
  for (const [key, value] of themeTokens(theme)) {
    const id = camel(key);
    lines.push(
      Array.isArray(value)
        ? `        static let ${id}: [Color] = [${value.map(swiftColor).join(", ")}]`
        : `        static let ${id} = ${swiftColor(value)}`,
    );
  }
  return `    enum ${name} {\n${lines.join("\n")}\n    }`;
}

const swift = [
  `// ${NOTE} Fuente: tokens.json`,
  "import SwiftUI",
  "",
  "/// Colores de marca Lino por tema.",
  "enum LinoTokens {",
  [
    swiftTheme("claro", "Claro"),
    swiftTheme("oscuro", "Oscuro"),
    swiftTheme("buckme", "Buckme"),
  ].join("\n\n"),
  "}",
].join("\n") + "\n";

// ---------- Salida ----------

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "tokens.css"), css);
writeFileSync(join(outDir, "LinoTokens.swift"), swift);
console.log(`Tokens generados en ${outDir}`);

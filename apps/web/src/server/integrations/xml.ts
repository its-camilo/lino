// Parser XML mínimo para los reportes Flex de IBKR: elementos, atributos y texto.
// No soporta DTD, CDATA ni espacios de nombres. Para los reportes de Flex basta.
// No expande entidades externas: solo decodifica las básicas y los caracteres numéricos.

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const MAX_BYTES = 25 * 1024 * 1024;

// Etiquetas de apertura, cierre y autocierre. Comentarios, declaraciones y procesamiento se saltan.
const TOKEN = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([A-Za-z_][\w.:-]*)\s*>|<([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ATTR = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith("#x")) return String.fromCodePoint(parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(parseInt(body.slice(1), 10));
    return ENTITIES[body] ?? match;
  });
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of raw.matchAll(ATTR)) {
    const value = match[2] ?? match[3] ?? "";
    attrs[match[1] ?? ""] = decodeEntities(value);
  }
  return attrs;
}

// Devuelve el elemento raíz. Lanza un error genérico si el documento no está bien formado.
export function parseXml(xml: string): XmlNode {
  if (Buffer.byteLength(xml, "utf8") > MAX_BYTES) throw new Error("El reporte XML es demasiado grande");

  const root: XmlNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let cursor = 0;

  for (const match of xml.matchAll(TOKEN)) {
    const top = stack[stack.length - 1] ?? root;
    const between = xml.slice(cursor, match.index);
    if (between.trim() !== "") top.text += decodeEntities(between);
    cursor = match.index + match[0].length;

    const [token, closeName, openName, rawAttrs = "", selfClosing] = match;
    if (token.startsWith("<!--") || token.startsWith("<?") || token.startsWith("<!DOCTYPE")) continue;

    if (closeName !== undefined) {
      if (stack.length === 1 || top.name !== closeName) throw new Error("XML mal formado: etiqueta de cierre inesperada");
      stack.pop();
      continue;
    }

    if (openName !== undefined) {
      const node: XmlNode = { name: openName, attrs: parseAttributes(rawAttrs), children: [], text: "" };
      top.children.push(node);
      if (selfClosing !== "/") stack.push(node);
    }
  }

  const tail = xml.slice(cursor);
  if (stack.length !== 1 || tail.includes("<")) throw new Error("XML mal formado: faltan etiquetas de cierre");

  const first = root.children[0];
  if (!first) throw new Error("XML vacío");
  for (const node of walk(first)) node.text = node.text.trim();
  return first;
}

function* walk(node: XmlNode): Generator<XmlNode> {
  yield node;
  for (const child of node.children) yield* walk(child);
}

// Hijos directos con ese nombre.
export function childrenNamed(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.name === name);
}

// Todos los descendientes con ese nombre, en orden de documento.
export function descendantsNamed(node: XmlNode, name: string): XmlNode[] {
  const found: XmlNode[] = [];
  for (const child of walk(node)) {
    if (child !== node && child.name === name) found.push(child);
  }
  return found;
}

// Texto de un hijo directo, o undefined si no existe. Los nombres de Flex cambian entre versiones,
// así que la búsqueda no distingue mayúsculas.
export function childText(node: XmlNode, name: string): string | undefined {
  const lower = name.toLowerCase();
  return node.children.find((child) => child.name.toLowerCase() === lower)?.text;
}

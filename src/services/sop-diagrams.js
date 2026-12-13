/**
 * Diagrams for the SOP library: architecture images (PNG, JPEG, GIF, WebP),
 * SVG and draw.io files from Git or upload, and images inside Word documents.
 *
 *   - which images belong to a document: Markdown / HTML image references,
 *     files with the same name next to it (arch-001.md + arch-001.png), and a
 *     folder named after it (arch-001/ or diagrams/arch-001*)
 *   - what a diagram says: SVG and draw.io labels, alt text and file names
 *     become a searchable "Diagrams" section, so "checkout → redis" in a
 *     diagram can match an incident (PNG content itself is not read)
 *   - safety: SVG is cleaned (no scripts, event handlers, external links or
 *     foreign objects) and served as an image with a locked-down policy
 */
import { inflateRawSync } from "node:zlib";

export const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|drawio)$/i;
export const DOC_EXT = /\.(md|markdown|txt|docx|pdf)$/i;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGES_PER_DOC = 12;

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", drawio: "application/vnd.jgraph.mxfile" };
export const mimeOf = (name = "") => MIME[(String(name).match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase()] || "application/octet-stream";
export const isImage = (mime = "") => /^image\//.test(mime);

/* ───────────── what a diagram says ───────────── */

const decodeEntities = (s) => String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&");
const stripTags = (s) => decodeEntities(String(s).replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

/** draw.io <diagram> content may be compressed (deflate + base64 + URI-encoded). */
function drawioXml(xml) {
  return String(xml).replace(/<diagram([^>]*)>([\s\S]*?)<\/diagram>/g, (all, attrs, body) => {
    const b = body.trim();
    if (!b || b.startsWith("<")) return all;
    try { return `<diagram${attrs}>${decodeURIComponent(inflateRawSync(Buffer.from(b, "base64")).toString("utf8"))}</diagram>`; } catch { return all; }
  });
}

/** Labels written in an SVG or draw.io diagram (shapes, arrows, titles). */
export function diagramLabels(name, buf) {
  const ext = (String(name).match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (!["svg", "drawio"].includes(ext)) return [];
  let xml = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf || "");
  // draw.io SVG / draw.io files carry the model in a content attribute or <diagram> elements.
  const content = xml.match(/\scontent="([^"]+)"/)?.[1];
  if (content) xml += decodeEntities(content);
  xml = drawioXml(xml);
  const out = [];
  for (const m of xml.matchAll(/<(text|tspan|title|desc)\b[^>]*>([\s\S]*?)<\/\1>/gi)) out.push(stripTags(m[2]));
  for (const m of xml.matchAll(/\b(?:value|label)="([^"]*)"/g)) out.push(stripTags(decodeEntities(m[1])));
  return [...new Set(out.map((x) => x.slice(0, 120)).filter((x) => x && x.length > 1 && !/^[\d.\s%-]+$/.test(x)))].slice(0, 80);
}

/** SVG without scripts, event handlers, external references or foreign objects. */
export function sanitizeSvg(text = "") {
  return String(text)
    .replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<script[^>]*\/>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|xlink:href)\s*=\s*("|')\s*(javascript:|data:text\/html|https?:)[^"']*\2/gi, "")
    .replace(/<\?xml-stylesheet[^>]*>/gi, "")
    .replace(/@import[^;]+;/gi, "");
}

/* ───────────── which images belong to a document ───────────── */

const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseOf = (p) => p.split("/").pop().replace(/\.[a-z0-9]+$/i, "");
function resolve(from, rel) {
  if (/^[a-z]+:\/\//i.test(rel) || rel.startsWith("data:")) return null;
  const parts = (rel.startsWith("/") ? rel.slice(1) : `${dirOf(from) ? `${dirOf(from)}/` : ""}${rel}`).split("?")[0].split("#")[0].split("/");
  const out = [];
  for (const x of parts) { if (x === "..") out.pop(); else if (x && x !== ".") out.push(decodeURIComponent(x)); }
  return out.join("/");
}

/** Image references in Markdown / HTML: [{ path, alt }]. */
export function imageRefs(text = "", docPath = "") {
  const refs = [];
  for (const m of String(text).matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"([^"]*)")?\s*\)/g)) { const p = resolve(docPath, m[2]); if (p) refs.push({ path: p, alt: m[1] || m[3] || "" }); }
  for (const m of String(text).matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) { const p = resolve(docPath, m[1]); if (p) refs.push({ path: p, alt: m[0].match(/\balt=["']([^"']*)["']/i)?.[1] || "" }); }
  return refs;
}

/** The images in the repository that belong to this document. */
export function imagesFor(docPath, imagePaths = [], text = "") {
  const set = new Set(imagePaths);
  const out = new Map();
  for (const r of imageRefs(text, docPath)) if (set.has(r.path)) out.set(r.path, r.alt);
  const base = baseOf(docPath).toLowerCase(), dir = dirOf(docPath);
  for (const p of imagePaths) {
    if (out.has(p)) continue;
    const pb = baseOf(p).toLowerCase().replace(/\.drawio$/, ""), pd = dirOf(p);
    const sameName = pd === dir && (pb === base || pb.startsWith(`${base}-`) || pb.startsWith(`${base}_`));
    const ownFolder = pd === (dir ? `${dir}/${baseOf(docPath)}` : baseOf(docPath)) || (/(^|\/)(diagrams?|images?|img|assets)$/i.test(pd) && dirOf(pd) === dir && (pb === base || pb.startsWith(`${base}-`) || pb.startsWith(`${base}_`)));
    if (sameName || ownFolder) out.set(p, "");
  }
  return [...out.entries()].slice(0, MAX_IMAGES_PER_DOC).map(([path, alt]) => ({ path, alt }));
}

/* ───────────── images inside Word documents ───────────── */

/** Images embedded in a .docx: [{ name, mime, data (Buffer), alt }]. */
export async function docxImages(buffer) {
  const mammoth = (await import("mammoth")).default;
  const images = [];
  await mammoth.convertToHtml({ buffer }, {
    convertImage: mammoth.images.imgElement(async (img) => {
      const b64 = await img.read("base64");
      const data = Buffer.from(b64, "base64");
      const ext = String(img.contentType || "").split("/")[1]?.replace("jpeg", "jpg") || "bin";
      if (/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(img.contentType) && data.length <= MAX_IMAGE_BYTES && images.length < MAX_IMAGES_PER_DOC) {
        images.push({ name: `figure-${images.length + 1}.${ext === "svg+xml" ? "svg" : ext}`, mime: img.contentType, data, alt: img.altText || "" });
      }
      return { src: "" };
    }),
  });
  return images;
}

/** The searchable "Diagrams" section for a document. */
export function diagramsSection(diagrams = []) {
  if (!diagrams.length) return null;
  const lines = diagrams.map((d) => `- Diagram ${d.name}${d.alt ? `: ${d.alt}` : ""}${d.labels?.length ? ` — shows ${d.labels.slice(0, 40).join(", ")}` : ""}`);
  return { heading: "Diagrams", text: lines.join("\n").slice(0, 6000) };
}

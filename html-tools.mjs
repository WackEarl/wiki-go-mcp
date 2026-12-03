// HTML-Auswertung fuer Wiki-Go.
// - Seitenliste aus der Seitenleiste (fuer das Viewer-Konto gibt es keine JSON-Liste).
// - Seite als Markdown: Editor/Admin bekommen die Quelle ueber /api/source; Viewer bekommen
//   das gerenderte HTML aus <div class="markdown-content"> nach Markdown gewandelt.

import { parse } from "node-html-parser";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
  emDelimiter: "*",
});
turndown.use(gfm);
turndown.remove(["script", "style", "noscript"]);

function cleanText(s) {
  return s.replace(/\s+/g, " ").trim();
}

// href -> Wiki-Pfad; null, wenn es kein interner Seitenlink ist.
export function hrefToDocPath(href) {
  if (!href || !href.startsWith("/") || href.startsWith("//")) return null;
  const path = href.split(/[?#]/)[0];
  if (/^\/(static|api|login|sitemap|favicon|logo|manifest|opensearch)\b/.test(path)) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  decoded = decoded.replace(/\/+$/, "");
  return decoded === "" ? "/" : decoded;
}

export function extractNavPages(html) {
  const root = parse(html);
  const nav = root.querySelector(".nav-items");
  const pages = [];
  const seen = new Set(["/"]);
  pages.push({ path: "/", title: "Startseite" });
  if (!nav) return pages;
  for (const a of nav.querySelectorAll("a[href]")) {
    const path = hrefToDocPath(a.getAttribute("href"));
    if (!path || seen.has(path)) continue;
    seen.add(path);
    pages.push({ path, title: cleanText(a.text) });
  }
  return pages;
}

export function htmlContentToMarkdown(html) {
  const root = parse(html);
  const content = root.querySelector(".markdown-content");
  if (!content) return null;
  return turndown.turndown(content.innerHTML).trim() + "\n";
}

export function extractPageTitle(html) {
  const root = parse(html);
  const h1 = root.querySelector(".markdown-content h1");
  return h1 ? cleanText(h1.text) : null;
}

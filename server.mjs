#!/usr/bin/env node
// wikigo-mcp: kleiner MCP-Server (stdio) fuer Wiki-Go.
// Modus ueber WIKIGO_MODE:
//   read  -> Konto bots  (Viewer):  list_pages, read_page, search_pages
//   write -> Konto lucky (Editor): zusaetzlich create_page, save_page, move_page, delete_page
// Umgebungsvariablen: WIKIGO_URL, WIKIGO_BOTS_USER, WIKIGO_BOTS_PASSWORD,
//                     WIKIGO_LUCKY_USER, WIKIGO_LUCKY_PASSWORD
// Passwoerter werden nie ausgegeben oder geloggt.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { WikiGoClient, WikiGoError, normalizeDocPath, parseJson } from "./wikigo-client.mjs";
import { extractNavPages, htmlContentToMarkdown, extractPageTitle } from "./html-tools.mjs";
import { mergeHomeSearchResult, normalizeDocumentList } from "./wiki-parse.mjs";

const MODE = (process.env.WIKIGO_MODE || "read").toLowerCase();
if (MODE !== "read" && MODE !== "write") {
  console.error("WIKIGO_MODE muss read oder write sein.");
  process.exit(1);
}
const WRITE = MODE === "write";
const ACCOUNT = WRITE ? "lucky" : "bots";

const client = new WikiGoClient({
  baseUrl: process.env.WIKIGO_URL,
  username: WRITE ? process.env.WIKIGO_LUCKY_USER : process.env.WIKIGO_BOTS_USER,
  password: WRITE ? process.env.WIKIGO_LUCKY_PASSWORD : process.env.WIKIGO_BOTS_PASSWORD,
  account: ACCOUNT,
});

const MAX_CONTENT_CHARS = 2_000_000;

function textResult(text) {
  return { content: [{ type: "text", text }] };
}
function jsonResult(obj) {
  return textResult(JSON.stringify(obj, null, 2));
}
function errorResult(err) {
  const message = err instanceof WikiGoError ? err.message : `Unerwarteter Fehler: ${err?.name ?? "Error"}`;
  return { content: [{ type: "text", text: message }], isError: true };
}

function apiMessage(text) {
  try {
    const j = JSON.parse(text);
    return typeof j.message === "string" ? j.message : "";
  } catch {
    return "";
  }
}

function fail(status, text, what) {
  const detail = apiMessage(text);
  return new WikiGoError(`${what} fehlgeschlagen (HTTP ${status})${detail ? ": " + detail : ""}.`, status);
}

// ---------- Lesen ----------

async function getSource(docPath) {
  // Nur Editor/Admin: liefert den Markdown-Quelltext.
  return client.request("GET", client.encodePath("/api/source", docPath), { accept: "text/plain" });
}

async function getPageHtml(docPath) {
  return client.request("GET", client.encodePath("", docPath), { accept: "text/html" });
}

async function listPages() {
  if (WRITE) {
    const res = await client.request("GET", "/api/documents/list", { accept: "application/json" });
    // Editor/Admin: 200 mit {success:true, documents:[...]} oder documents:null
    // (leere Go-Slice). Viewer bekommt 401; dann Seitenleiste.
    if (res.status === 200) {
      const pages = normalizeDocumentList(parseJson(res.text, "Seitenliste"));
      if (pages) return { quelle: "api/documents/list", pages };
    }
    // Faellt bei Fehler auf die Seitenleiste zurueck.
  }
  const res = await getPageHtml("/");
  if (res.status !== 200) throw fail(res.status, res.text, "Seitenliste");
  return { quelle: "Seitenleiste (HTML)", pages: extractNavPages(res.text) };
}

async function readPage(docPath) {
  if (WRITE) {
    const res = await getSource(docPath);
    if (res.status === 200) return { path: docPath, format: "markdown-quelle", markdown: res.text };
    if (res.status !== 401 && res.status !== 403) throw fail(res.status, res.text, "Seite lesen");
  }
  const res = await getPageHtml(docPath);
  if (res.status === 404) throw new WikiGoError(`Seite nicht gefunden: ${docPath}`, 404);
  if (res.status !== 200) throw fail(res.status, res.text, "Seite lesen");
  const markdown = htmlContentToMarkdown(res.text);
  if (markdown === null) throw new WikiGoError("Seiteninhalt nicht gefunden (kein markdown-content im HTML).");
  return {
    path: docPath,
    title: extractPageTitle(res.text),
    format: "markdown-aus-html",
    hinweis: "Aus dem gerenderten HTML gewandelt, kann vom Quelltext abweichen (z. B. Frontmatter, Wiki-Go-Shortcodes).",
    markdown,
  };
}

async function readHomeMarkdown() {
  if (WRITE) {
    const res = await getSource("/");
    if (res.status === 200) return res.text;
    if (res.status !== 401 && res.status !== 403) throw fail(res.status, res.text, "Startseite lesen");
  }
  const res = await getPageHtml("/");
  if (res.status !== 200) return null;
  return htmlContentToMarkdown(res.text);
}

async function searchPages(query) {
  // GET und POST /api/search liefern dieselbe JSON-Liste {title,path,excerpt}.
  // Wiki-Go 1.9.7 indexiert die Startseite ("/") nicht (searchDocumentPath).
  const res = await client.request("GET", "/api/search?q=" + encodeURIComponent(query), { accept: "application/json" });
  if (res.status !== 200) throw fail(res.status, res.text, "Suche");
  const results = parseJson(res.text, "Suche");
  const home = await readHomeMarkdown();
  return mergeHomeSearchResult(results, query, home);
}

// ---------- Schreiben (nur Modus write) ----------

async function pageExists(docPath) {
  const res = await getSource(docPath);
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  throw fail(res.status, res.text, "Seite pruefen");
}

async function saveRaw(docPath, markdown) {
  const res = await client.request("POST", client.encodePath("/api/save", docPath), {
    body: markdown,
    contentType: "text/plain; charset=utf-8",
    accept: "application/json",
  });
  if (res.status !== 200) throw fail(res.status, res.text, "Speichern");
}

async function createPage(docPath, title, content) {
  if (docPath === "/") throw new WikiGoError("Die Startseite kann nicht angelegt werden.");
  const res = await client.request("POST", "/api/document/create", {
    body: JSON.stringify({ title, path: docPath, type: "markdown" }),
    contentType: "application/json",
    accept: "application/json",
  });
  if (res.status === 409) throw new WikiGoError(`Seite existiert schon: ${docPath}`, 409);
  if (res.status !== 200) throw fail(res.status, res.text, "Seite anlegen");
  if (content !== undefined) {
    try {
      await saveRaw(docPath, content);
    } catch (err) {
      throw new WikiGoError(`Seite wurde angelegt, aber der Inhalt konnte nicht gespeichert werden: ${err.message}`);
    }
  }
  return { path: docPath, angelegt: true, inhalt_gespeichert: content !== undefined };
}

async function savePage(docPath, markdown) {
  if (!(await pageExists(docPath))) {
    throw new WikiGoError(`Seite existiert nicht: ${docPath}. Zum Anlegen create_page verwenden.`, 404);
  }
  await saveRaw(docPath, markdown);
  return { path: docPath, gespeichert: true, hinweis: "Wiki-Go legt vorher automatisch eine Version an." };
}

function checkSlug(slug) {
  if (slug === undefined) return;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug) || slug === "." || slug === "..") {
    throw new WikiGoError("new_slug darf nur Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich enthalten.");
  }
}

async function movePage(sourcePath, targetPath, newSlug) {
  checkSlug(newSlug);
  if (sourcePath === "/") throw new WikiGoError("Die Startseite kann nicht verschoben werden.");
  if (targetPath === undefined && newSlug === undefined) {
    throw new WikiGoError("target_parent oder new_slug angeben.");
  }
  const body = { sourcePath };
  if (targetPath !== undefined) body.targetPath = targetPath;
  if (newSlug !== undefined) body.newSlug = newSlug;
  const res = await client.request("POST", "/api/document/move", {
    body: JSON.stringify(body),
    contentType: "application/json",
    accept: "application/json",
  });
  if (res.status !== 200) throw fail(res.status, res.text, "Verschieben");
  const data = parseJson(res.text, "Verschieben");
  return { success: data.success, oldPath: data.oldPath, newPath: data.newPath };
}

async function deletePage(docPath) {
  if (docPath === "/") throw new WikiGoError("Die Startseite kann nicht geloescht werden.");
  const res = await client.request("DELETE", client.encodePath("/api/document", docPath), { accept: "application/json" });
  if (res.status !== 200) throw fail(res.status, res.text, "Loeschen");
  return { path: docPath, geloescht: true, hinweis: "Der Ordner der Seite samt Unterseiten, Versionen und Kommentaren ist entfernt." };
}

// ---------- MCP-Tools ----------

const server = new McpServer({ name: WRITE ? "wikigo-write" : "wikigo", version: "0.1.0" });

const pathArg = z.string().min(1).describe('Wiki-Pfad der Seite, z. B. "/dienste-und-container/mcp-hub" oder "/" fuer die Startseite');

function wrap(fn) {
  return async (args) => {
    try {
      return await fn(args ?? {});
    } catch (err) {
      return errorResult(err);
    }
  };
}

server.registerTool(
  "list_pages",
  {
    description: "Listet alle Wiki-Seiten (Pfad und Titel), die das Konto sehen darf.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  wrap(async () => jsonResult(await listPages())),
);

server.registerTool(
  "read_page",
  {
    description:
      "Liest eine Wiki-Seite als Markdown. Mit Editor-Konto der Quelltext, mit Viewer-Konto aus dem gerenderten HTML gewandelt.",
    inputSchema: { path: pathArg },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ path }) => jsonResult(await readPage(normalizeDocPath(path)))),
);

server.registerTool(
  "search_pages",
  {
    description: "Volltextsuche in Wiki-Go. Liefert Treffer mit Titel, Pfad und Auszug.",
    inputSchema: { query: z.string().min(1).max(500).describe("Suchbegriff") },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ query }) => jsonResult(await searchPages(query))),
);

if (WRITE) {
  server.registerTool(
    "create_page",
    {
      description: "Legt eine neue Wiki-Seite an (Fehler, wenn sie schon existiert). Optional gleich mit Markdown-Inhalt.",
      inputSchema: {
        path: pathArg,
        title: z.string().min(1).max(300).describe("Titel der Seite (wird als Ueberschrift gesetzt, wenn kein Inhalt angegeben ist)"),
        content: z.string().max(MAX_CONTENT_CHARS).optional().describe("Optionaler Markdown-Inhalt der neuen Seite"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    wrap(async ({ path, title, content }) => jsonResult(await createPage(normalizeDocPath(path), title, content))),
  );

  server.registerTool(
    "save_page",
    {
      description:
        "Speichert den Markdown-Inhalt einer bestehenden Seite (ersetzt den ganzen Inhalt). Existiert die Seite nicht, gibt es einen Fehler.",
      inputSchema: {
        path: pathArg,
        markdown: z.string().max(MAX_CONTENT_CHARS).describe("Vollstaendiger neuer Markdown-Inhalt der Seite"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    wrap(async ({ path, markdown }) => jsonResult(await savePage(normalizeDocPath(path), markdown))),
  );

  server.registerTool(
    "move_page",
    {
      description:
        "Verschiebt eine Seite (mit Unterseiten) in einen anderen Ordner und/oder benennt sie um. Nur per Unlock freigeschaltet.",
      inputSchema: {
        source_path: pathArg,
        target_parent: z
          .string()
          .optional()
          .describe('Zielordner, z. B. "/netzwerk" oder "/" fuer die oberste Ebene. Weglassen = gleicher Ordner.'),
        new_slug: z.string().optional().describe("Neuer Ordnername (Slug) der Seite, ohne Schraegstriche"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    wrap(async ({ source_path, target_parent, new_slug }) =>
      jsonResult(
        await movePage(
          normalizeDocPath(source_path),
          target_parent === undefined ? undefined : normalizeDocPath(target_parent),
          new_slug,
        ),
      ),
    ),
  );

  server.registerTool(
    "delete_page",
    {
      description:
        "Loescht eine Seite samt Unterseiten, Versionen und Kommentaren endgueltig. Nur per Unlock freigeschaltet.",
      inputSchema: { path: pathArg },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    wrap(async ({ path }) => jsonResult(await deletePage(normalizeDocPath(path)))),
  );
}

const transport = new StdioServerTransport();
await server.connect(transport);

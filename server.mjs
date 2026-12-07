#!/usr/bin/env node
// wiki-go-mcp: small stdio MCP server for Wiki-Go.
// Mode is set with WIKIGO_MODE:
//   read  -> list_pages, read_page, search_pages, list_comments, read_comment, add_comment
//   write -> also create_page, save_page, move_page, delete_page, delete_comment
// Environment: WIKIGO_URL, WIKIGO_USER, WIKIGO_PASSWORD
// Passwords are never printed or logged.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { WikiGoClient, WikiGoError, normalizeDocPath, parseJson } from "./wikigo-client.mjs";
import { extractNavPages, htmlContentToMarkdown, extractPageTitle } from "./html-tools.mjs";
import { mergeHomeSearchResult, normalizeDocumentList } from "./wiki-parse.mjs";

const MODE = (process.env.WIKIGO_MODE || "read").toLowerCase();
if (MODE !== "read" && MODE !== "write") {
  console.error("WIKIGO_MODE must be read or write.");
  process.exit(1);
}
const WRITE = MODE === "write";

const client = new WikiGoClient({
  baseUrl: process.env.WIKIGO_URL,
  username: process.env.WIKIGO_USER,
  password: process.env.WIKIGO_PASSWORD,
});

const MAX_CONTENT_CHARS = 2_000_000;

function textResult(text) {
  return { content: [{ type: "text", text }] };
}
function jsonResult(obj) {
  return textResult(JSON.stringify(obj, null, 2));
}
function errorResult(err) {
  const message = err instanceof WikiGoError ? err.message : `Unexpected error: ${err?.name ?? "Error"}`;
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
  return new WikiGoError(`${what} failed (HTTP ${status})${detail ? ": " + detail : ""}.`, status);
}

// ---------- Read ----------

async function getSource(docPath) {
  // Editor/admin only: returns the Markdown source.
  return client.request("GET", client.encodePath("/api/source", docPath), { accept: "text/plain" });
}

async function getPageHtml(docPath) {
  return client.request("GET", client.encodePath("", docPath), { accept: "text/html" });
}

async function listPages() {
  if (WRITE) {
    const res = await client.request("GET", "/api/documents/list", { accept: "application/json" });
    // Editor/admin: 200 with {success:true, documents:[...]} or documents:null
    // (empty Go slice). A viewer gets 401; then fall back to the sidebar.
    if (res.status === 200) {
      const pages = normalizeDocumentList(parseJson(res.text, "page list"));
      if (pages) return { source: "api/documents/list", pages };
    }
    // Fall back to the sidebar if the API list cannot be used.
  }
  const res = await getPageHtml("/");
  if (res.status !== 200) throw fail(res.status, res.text, "Listing pages");
  return { source: "sidebar (HTML)", pages: extractNavPages(res.text) };
}

async function readPage(docPath) {
  if (WRITE) {
    const res = await getSource(docPath);
    if (res.status === 200) return { path: docPath, format: "markdown-source", markdown: res.text };
    if (res.status !== 401 && res.status !== 403) throw fail(res.status, res.text, "Reading page");
  }
  const res = await getPageHtml(docPath);
  if (res.status === 404) throw new WikiGoError(`Page not found: ${docPath}`, 404);
  if (res.status !== 200) throw fail(res.status, res.text, "Reading page");
  const markdown = htmlContentToMarkdown(res.text);
  if (markdown === null) throw new WikiGoError("Page content not found (no markdown-content in the HTML).");
  return {
    path: docPath,
    title: extractPageTitle(res.text),
    format: "markdown-from-html",
    note: "Converted from rendered HTML; may differ from the source (for example front matter or Wiki-Go shortcodes).",
    markdown,
  };
}

async function readHomeMarkdown() {
  if (WRITE) {
    const res = await getSource("/");
    if (res.status === 200) return res.text;
    if (res.status !== 401 && res.status !== 403) throw fail(res.status, res.text, "Reading home page");
  }
  const res = await getPageHtml("/");
  if (res.status !== 200) return null;
  return htmlContentToMarkdown(res.text);
}

async function searchPages(query) {
  // GET and POST /api/search return the same JSON list {title,path,excerpt}.
  // Wiki-Go 1.9.7 does not index the home page ("/") (searchDocumentPath).
  const res = await client.request("GET", "/api/search?q=" + encodeURIComponent(query), { accept: "application/json" });
  if (res.status !== 200) throw fail(res.status, res.text, "Search");
  const results = parseJson(res.text, "search");
  const home = await readHomeMarkdown();
  return mergeHomeSearchResult(results, query, home);
}

// ---------- Write (write mode only) ----------

async function pageExists(docPath) {
  const res = await getSource(docPath);
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  throw fail(res.status, res.text, "Checking page");
}

async function saveRaw(docPath, markdown) {
  const res = await client.request("POST", client.encodePath("/api/save", docPath), {
    body: markdown,
    contentType: "text/plain; charset=utf-8",
    accept: "application/json",
  });
  if (res.status !== 200) throw fail(res.status, res.text, "Saving");
}

async function createPage(docPath, title, content) {
  if (docPath === "/") throw new WikiGoError("The home page cannot be created.");
  const res = await client.request("POST", "/api/document/create", {
    body: JSON.stringify({ title, path: docPath, type: "markdown" }),
    contentType: "application/json",
    accept: "application/json",
  });
  if (res.status === 409) throw new WikiGoError(`Page already exists: ${docPath}`, 409);
  if (res.status !== 200) throw fail(res.status, res.text, "Creating page");
  if (content !== undefined) {
    try {
      await saveRaw(docPath, content);
    } catch (err) {
      throw new WikiGoError(`The page was created, but its content could not be saved: ${err.message}`);
    }
  }
  return { path: docPath, created: true, content_saved: content !== undefined };
}

async function savePage(docPath, markdown) {
  if (!(await pageExists(docPath))) {
    throw new WikiGoError(`Page does not exist: ${docPath}. Use create_page to create it.`, 404);
  }
  await saveRaw(docPath, markdown);
  return { path: docPath, saved: true, note: "Wiki-Go automatically creates a version first." };
}

function checkSlug(slug) {
  if (slug === undefined) return;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug) || slug === "." || slug === "..") {
    throw new WikiGoError("new_slug may only contain letters, digits, period, underscore, and hyphen.");
  }
}

async function movePage(sourcePath, targetPath, newSlug) {
  checkSlug(newSlug);
  if (sourcePath === "/") throw new WikiGoError("The home page cannot be moved.");
  if (targetPath === undefined && newSlug === undefined) {
    throw new WikiGoError("Provide target_parent or new_slug.");
  }
  const body = { sourcePath };
  if (targetPath !== undefined) body.targetPath = targetPath;
  if (newSlug !== undefined) body.newSlug = newSlug;
  const res = await client.request("POST", "/api/document/move", {
    body: JSON.stringify(body),
    contentType: "application/json",
    accept: "application/json",
  });
  if (res.status !== 200) throw fail(res.status, res.text, "Moving page");
  const data = parseJson(res.text, "move");
  return { success: data.success, oldPath: data.oldPath, newPath: data.newPath };
}

async function deletePage(docPath) {
  if (docPath === "/") throw new WikiGoError("The home page cannot be deleted.");
  const res = await client.request("DELETE", client.encodePath("/api/document", docPath), { accept: "application/json" });
  if (res.status !== 200) throw fail(res.status, res.text, "Deleting page");
  return { path: docPath, deleted: true, note: "The page folder, including subpages, versions, and comments, has been removed." };
}

// ---------- Comments ----------
// Wiki-Go comment APIs (leomoon-studios/wiki-go, internal/handlers/comments.go):
//   GET    /api/comments/{docPath}
//   POST   /api/comments/add/{docPath}           body: { "content": "..." }
//   DELETE /api/comments/delete/{docPath}/{id}   admin only
// The homepage is addressed as "pages/home", not "/".

const COMMENT_ID_RE = /^\d{14}_[^/\\]+\.md$/;
const MAX_COMMENT_CHARS = 50_000;

function commentsApiDocPath(docPath) {
  return docPath === "/" ? "/pages/home" : docPath;
}

function commentsUrl(prefix, docPath, commentId) {
  let path = client.encodePath(prefix, commentsApiDocPath(docPath));
  if (commentId !== undefined) path += "/" + encodeURIComponent(commentId);
  return path;
}

function normalizeCommentId(id) {
  if (typeof id !== "string" || !COMMENT_ID_RE.test(id) || id !== id.trim()) {
    throw new WikiGoError("Invalid comment id (expected {YYYYMMDDhhmmss}_{username}.md).");
  }
  return id;
}

function normalizeComment(raw) {
  return {
    id: raw.ID ?? raw.id,
    author: raw.Author ?? raw.author,
    timestamp: raw.Timestamp ?? raw.timestamp,
    timestamp_unix: raw.TimestampUnix ?? raw.timestamp_unix,
    content: raw.Content ?? raw.content,
    formatted_time: raw.FormattedTime ?? raw.formatted_time,
  };
}

async function listComments(docPath) {
  const res = await client.request("GET", commentsUrl("/api/comments", docPath), { accept: "application/json" });
  if (res.status !== 200) throw fail(res.status, res.text, "Listing comments");
  const data = parseJson(res.text, "comments");
  const list = Array.isArray(data.comments) ? data.comments : [];
  return { path: docPath, comments: list.map(normalizeComment) };
}

async function readComment(docPath, commentId) {
  const { comments } = await listComments(docPath);
  const found = comments.find((c) => c.id === commentId);
  if (!found) throw new WikiGoError(`Comment not found: ${commentId}`, 404);
  return { path: docPath, comment: found };
}

async function addComment(docPath, content) {
  if (typeof content !== "string" || content.trim() === "") {
    throw new WikiGoError("Comment content cannot be empty.");
  }
  const res = await client.request("POST", commentsUrl("/api/comments/add", docPath), {
    body: JSON.stringify({ content }),
    contentType: "application/json",
    accept: "application/json",
  });
  if (res.status !== 200) throw fail(res.status, res.text, "Adding comment");
  return { path: docPath, added: true };
}

async function deleteComment(docPath, commentId) {
  const res = await client.request("DELETE", commentsUrl("/api/comments/delete", docPath, commentId), {
    accept: "application/json",
  });
  if (res.status !== 200) throw fail(res.status, res.text, "Deleting comment");
  return { path: docPath, comment_id: commentId, deleted: true };
}

// ---------- MCP tools ----------

const server = new McpServer({ name: WRITE ? "wikigo-write" : "wikigo", version: "0.2.0" });

const pathArg = z.string().min(1).describe('Wiki path of the page, for example "/docs/example", or "/" for the home page');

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
    description: "List all wiki pages (path and title) that the account is allowed to see.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  wrap(async () => jsonResult(await listPages())),
);

server.registerTool(
  "read_page",
  {
    description:
      "Read a wiki page as Markdown. An editor account gets the source; a viewer account gets Markdown converted from the rendered HTML.",
    inputSchema: { path: pathArg },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ path }) => jsonResult(await readPage(normalizeDocPath(path)))),
);

server.registerTool(
  "search_pages",
  {
    description: "Full-text search in Wiki-Go. Returns matches with title, path, and excerpt.",
    inputSchema: { query: z.string().min(1).max(500).describe("Search query") },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ query }) => jsonResult(await searchPages(query))),
);

const commentIdArg = z
  .string()
  .min(1)
  .describe("Comment id as returned by list_comments, for example 20260102150405_username.md");

server.registerTool(
  "list_comments",
  {
    description: "List comments on a wiki page (id, author, timestamp, and Markdown content).",
    inputSchema: { path: pathArg },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ path }) => jsonResult(await listComments(normalizeDocPath(path)))),
);

server.registerTool(
  "read_comment",
  {
    description: "Read one comment on a wiki page by id. Uses the page comment list; there is no separate Wiki-Go endpoint.",
    inputSchema: { path: pathArg, comment_id: commentIdArg },
    annotations: { readOnlyHint: true },
  },
  wrap(async ({ path, comment_id }) =>
    jsonResult(await readComment(normalizeDocPath(path), normalizeCommentId(comment_id))),
  ),
);

server.registerTool(
  "add_comment",
  {
    description:
      "Add a Markdown comment to a wiki page. Wiki-Go allows any authenticated account (including a viewer) to comment, so this tool is available in read and write mode.",
    inputSchema: {
      path: pathArg,
      content: z.string().min(1).max(MAX_COMMENT_CHARS).describe("Markdown content of the comment"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  wrap(async ({ path, content }) => jsonResult(await addComment(normalizeDocPath(path), content))),
);

if (WRITE) {
  server.registerTool(
    "create_page",
    {
      description: "Create a new wiki page (fails if it already exists). Optionally set the Markdown content at the same time.",
      inputSchema: {
        path: pathArg,
        title: z.string().min(1).max(300).describe("Page title (used as the heading when no content is provided)"),
        content: z.string().max(MAX_CONTENT_CHARS).optional().describe("Optional Markdown content of the new page"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    wrap(async ({ path, title, content }) => jsonResult(await createPage(normalizeDocPath(path), title, content))),
  );

  server.registerTool(
    "save_page",
    {
      description:
        "Save the Markdown content of an existing page (replaces the entire content). Fails if the page does not exist.",
      inputSchema: {
        path: pathArg,
        markdown: z.string().max(MAX_CONTENT_CHARS).describe("Complete new Markdown content of the page"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    wrap(async ({ path, markdown }) => jsonResult(await savePage(normalizeDocPath(path), markdown))),
  );

  server.registerTool(
    "move_page",
    {
      description:
        "Move a page (including subpages) to another folder and/or rename it. This is a privileged operation.",
      inputSchema: {
        source_path: pathArg,
        target_parent: z
          .string()
          .optional()
          .describe('Destination folder, for example "/guides", or "/" for the top level. Omit to keep the same folder.'),
        new_slug: z.string().optional().describe("New folder name (slug) of the page, without slashes"),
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
        "Permanently delete a page, including its subpages, versions, and comments. This is a destructive operation.",
      inputSchema: { path: pathArg },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    wrap(async ({ path }) => jsonResult(await deletePage(normalizeDocPath(path)))),
  );

  server.registerTool(
    "delete_comment",
    {
      description:
        "Delete a comment from a wiki page. Wiki-Go allows this only for administrator accounts; an editor account is rejected with HTTP 403.",
      inputSchema: { path: pathArg, comment_id: commentIdArg },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    wrap(async ({ path, comment_id }) =>
      jsonResult(await deleteComment(normalizeDocPath(path), normalizeCommentId(comment_id))),
    ),
  );
}

const transport = new StdioServerTransport();
await server.connect(transport);

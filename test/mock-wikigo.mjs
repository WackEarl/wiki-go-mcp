// Wiki-Go mock for local tests. Recreates only the endpoints and permissions
// that the server uses (source: leomoon-studios/wiki-go, internal/handlers, internal/routes).
import http from "node:http";
import crypto from "node:crypto";

export function startMock({ users, privateWiki = true } = {}) {
  const docs = new Map(); // path -> markdown
  docs.set("/", "# Home\n\nWelcome to the wiki.\n");
  docs.set("/guides", "# Guides\n\nOverview.\n");
  docs.set("/guides/proxy", "# Proxy\n\nProxy. Table:\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n");
  docs.set("/docs/example", "# Example\n\nSample page.\n");
  const sessions = new Map(); // token -> {username, role}
  const comments = new Map(); // logical path ("/" or "/guides/proxy") -> comment objects
  const log = [];
  let failNextWith401 = 0;
  let loginAttempts = 0;
  let commentSeq = 0;
  let disableComments = false;

  const title = (md) => (md.match(/^# (.+)$/m) || [null, ""])[1];

  function sessionOf(req) {
    const cookie = req.headers.cookie || "";
    const m = cookie.match(/session_token=([^;]+)/);
    return m ? sessions.get(m[1]) : undefined;
  }
  const isEditor = (s) => s && (s.role === "editor" || s.role === "admin");

  function json(res, status, obj) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(obj));
  }
  function readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
  }
  function navHtml() {
    const paths = [...docs.keys()].filter((p) => p !== "/").sort();
    const items = paths
      .map((p) => `<div class="nav-item"><div class="nav-item-header"><a href="${p}">${title(docs.get(p))}</a></div></div>`)
      .join("\n");
    return `<div class="sidebar"><div class="nav-items">${items}</div></div>`;
  }
  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function renderMd(md) {
    // very simple conversion, for the mock only
    let html = "";
    const lines = md.split("\n");
    let inTable = false;
    let para = [];
    const flush = () => { if (para.length) { html += `<p>${para.join(" ")}</p>\n`; para = []; } };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const h = l.match(/^(#{1,6}) (.+)$/);
      if (/^\|/.test(l)) {
        flush();
        if (!inTable) { html += "<table><thead>"; inTable = "head"; }
        if (/^\|\s*-/.test(l)) { html += "</thead><tbody>"; inTable = "body"; continue; }
        const cells = l.split("|").slice(1, -1).map((c) => c.trim());
        const tag = inTable === "head" ? "th" : "td";
        html += "<tr>" + cells.map((c) => `<${tag}>${escapeHtml(c)}</${tag}>`).join("") + "</tr>";
        continue;
      } else if (inTable) { html += "</tbody></table>\n"; inTable = false; }
      if (h) { flush(); html += `<h${h[1].length}>${escapeHtml(h[2])}</h${h[1].length}>\n`; }
      else if (l.trim() === "") flush();
      else para.push(escapeHtml(l).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>"));
    }
    flush();
    if (inTable) html += "</tbody></table>\n";
    return html;
  }
  function pageHtml(p) {
    const md = docs.get(p);
    return `<html><body>${navHtml()}<div class="content"><div class="markdown-content" dir="auto">${renderMd(md)}</div></div></body></html>`;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const path = decodeURIComponent(url.pathname);
    log.push(`${req.method} ${path}`);
    const s = sessionOf(req);

    if (failNextWith401 > 0 && path !== "/api/login") {
      failNextWith401--;
      return json(res, 401, { success: false, message: "Unauthorized" });
    }

    if (path === "/api/login" && req.method === "POST") {
      loginAttempts++;
      const body = JSON.parse((await readBody(req)) || "{}");
      const u = users[body.username];
      if (!u || u.password !== body.password) return json(res, 401, { success: false, message: "Invalid credentials" });
      const token = crypto.randomBytes(16).toString("hex");
      sessions.set(token, { username: body.username, role: u.role });
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": [`session_token=${token}; Path=/; HttpOnly`, `session_user=${body.username}; Path=/`],
      });
      return res.end(JSON.stringify({ success: true }));
    }

    if (path === "/api/search") {
      if (privateWiki && !s) return json(res, 401, { success: false });
      let q = (url.searchParams.get("q") || "");
      if (req.method === "POST") {
        try { q = JSON.parse((await readBody(req)) || "{}").query || ""; } catch { q = ""; }
      } else if (req.method !== "GET") {
        res.writeHead(405, { Allow: "GET, POST" });
        return res.end("Method not allowed");
      }
      q = q.toLowerCase();
      const out = [];
      // Like Wiki-Go 1.9.7: the home page ("/") is not in the search index.
      for (const [p, md] of docs) {
        if (p === "/") continue;
        if (q && md.toLowerCase().includes(q)) out.push({ title: title(md), path: p, excerpt: "..." });
      }
      return json(res, 200, out);
    }

    if (path === "/api/documents/list") {
      if (!isEditor(s)) return json(res, 401, { success: false, message: "Unauthorized. Admin or editor access required.", documents: null });
      const listed = [...docs.keys()].filter((p) => p !== "/").map((p) => ({ title: title(docs.get(p)), path: p }));
      // An empty Go slice is serialized as null, not as [].
      return json(res, 200, { success: true, documents: listed.length ? listed : null });
    }

    if (path.startsWith("/api/source/")) {
      if (!isEditor(s)) return json(res, 401, { success: false, message: "Unauthorized. Admin or editor access required." });
      const p = path.slice("/api/source".length) || "/";
      if (!docs.has(p)) return json(res, 404, { success: false, message: "Document not found" });
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(docs.get(p));
    }

    if (path.startsWith("/api/save/") && req.method === "POST") {
      if (!isEditor(s)) return json(res, 401, { success: false });
      const p = path.slice("/api/save".length);
      docs.set(p, await readBody(req));
      return json(res, 200, { success: true, message: "Document saved successfully" });
    }

    if (path === "/api/document/create" && req.method === "POST") {
      if (!isEditor(s)) return json(res, 401, { success: false });
      const body = JSON.parse((await readBody(req)) || "{}");
      const p = body.path.startsWith("/") ? body.path : "/" + body.path;
      if (docs.has(p)) return json(res, 409, { success: false, message: "Document already exists" });
      docs.set(p, `# ${body.title}\n\nInhalt\n`);
      return json(res, 200, { success: true, url: p });
    }

    if (path === "/api/document/move" && req.method === "POST") {
      if (!isEditor(s)) return json(res, 401, { success: false });
      const body = JSON.parse((await readBody(req)) || "{}");
      const src = body.sourcePath;
      if (!docs.has(src)) return json(res, 404, { success: false, message: "Invalid document path" });
      const parent = body.targetPath !== undefined ? body.targetPath : src.slice(0, src.lastIndexOf("/")) || "/";
      const name = body.newSlug || src.slice(src.lastIndexOf("/") + 1);
      const dst = (parent === "/" ? "" : parent) + "/" + name;
      const md = docs.get(src);
      docs.delete(src);
      docs.set(dst, md);
      return json(res, 200, { success: true, newPath: dst.slice(1), oldPath: src.slice(1) });
    }

    if (path.startsWith("/api/document/") && req.method === "DELETE") {
      if (!isEditor(s)) return json(res, 401, { success: false });
      const p = path.slice("/api/document".length);
      if (!docs.has(p)) return json(res, 404, { success: false, message: "Document not found" });
      docs.delete(p);
      return json(res, 200, { success: true });
    }

    // Comments (source: leomoon-studios/wiki-go, internal/handlers/comments.go).
    // Homepage comments use the API path "pages/home".
    function commentLogicalPath(raw) {
      if (!raw) return null;
      if (raw.includes("..")) return null;
      const trimmed = raw.replace(/\/+$/, "");
      if (trimmed === "pages/home") return "/";
      return "/" + trimmed;
    }
    function commentFromParts(s, content) {
      commentSeq++;
      const ts = String(20260101000000 + commentSeq);
      const author = String(s.username).replace(/ /g, "_");
      return {
        ID: `${ts}_${author}.md`,
        Author: author,
        Timestamp: ts,
        TimestampUnix: Date.UTC(2026, 0, 1, 0, 0, commentSeq) / 1000,
        Content: content,
        RenderedHTML: `<p>${escapeHtml(content)}</p>`,
        FormattedTime: "Jan 1, 2026 at 00:00",
      };
    }

    if (path.startsWith("/api/comments/add/")) {
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" });
        return res.end("Method not allowed");
      }
      if (disableComments) return json(res, 403, { success: false, message: "Comments are disabled system-wide" });
      if (!s) return json(res, 401, { success: false, message: "Authentication required" });
      const raw = path.slice("/api/comments/add/".length);
      const docPath = commentLogicalPath(raw);
      if (!raw || !docPath) return json(res, 400, { success: false, message: raw ? "Invalid document path" : "Document path is required" });
      if (!docs.has(docPath)) return json(res, 404, { success: false, message: "Document not found" });
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch { return json(res, 400, { success: false, message: "Invalid request body" }); }
      if (!String(body.content ?? "").trim()) return json(res, 400, { success: false, message: "Comment content cannot be empty" });
      const c = commentFromParts(s, body.content);
      if (!comments.has(docPath)) comments.set(docPath, []);
      comments.get(docPath).push(c);
      return json(res, 200, { success: true, message: "Comment added successfully" });
    }

    if (path.startsWith("/api/comments/delete/")) {
      if (req.method !== "DELETE") {
        res.writeHead(405, { Allow: "DELETE" });
        return res.end("Method not allowed");
      }
      if (!s) return json(res, 401, { success: false, message: "Authentication required" });
      if (s.role !== "admin") return json(res, 403, { success: false, message: "Admin privileges required" });
      const rest = path.slice("/api/comments/delete/".length);
      const parts = rest.split("/");
      if (parts.length < 2 || parts.some((x) => x === "")) return json(res, 400, { success: false, message: "Invalid request format" });
      const commentID = parts[parts.length - 1];
      const raw = parts.slice(0, -1).join("/");
      const docPath = commentLogicalPath(raw);
      if (!docPath) return json(res, 400, { success: false, message: "Invalid document path" });
      const list = comments.get(docPath) || [];
      const idx = list.findIndex((c) => c.ID === commentID);
      if (idx === -1) return json(res, 500, { success: false, message: "Failed to delete comment" });
      list.splice(idx, 1);
      return json(res, 200, { success: true, message: "Comment deleted successfully" });
    }

    if (path.startsWith("/api/comments/")) {
      if (req.method !== "GET") {
        res.writeHead(405, { Allow: "GET" });
        return res.end("Method not allowed");
      }
      if (disableComments) return json(res, 200, { success: true, comments: [] });
      const raw = path.slice("/api/comments/".length);
      const docPath = commentLogicalPath(raw);
      if (!raw || !docPath) return json(res, 400, { success: false, message: raw ? "Invalid document path" : "Document path is required" });
      if (privateWiki && !s) return json(res, 401, { success: false, message: "Authentication required" });
      return json(res, 200, { success: true, comments: comments.get(docPath) || [] });
    }

    // HTML pages
    if (privateWiki && !s) {
      res.writeHead(303, { Location: `/login?redirect=${encodeURIComponent(path)}` });
      return res.end();
    }
    if (!docs.has(path)) {
      res.writeHead(404, { "Content-Type": "text/html" });
      return res.end("<html>404</html>");
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(pageHtml(path));
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        docs,
        log,
        sessions,
        comments,
        expireAllSessions: () => sessions.clear(),
        failNext: (n) => { failNextWith401 = n; },
        loginAttempts: () => loginAttempts,
        setDisableComments: (v) => { disableComments = v; },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

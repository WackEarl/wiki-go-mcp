// End-to-end test: start the mock and the MCP server as a child process (stdio).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMock } from "./mock-wikigo.mjs";
import { mergeHomeSearchResult, normalizeDocumentList } from "../wiki-parse.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, "..", "server.mjs");
const PW_VIEWER = "pw-viewer-" + Math.random().toString(36).slice(2);
const PW_EDITOR = "pw-editor-" + Math.random().toString(36).slice(2);
const PW_ADMIN = "pw-admin-" + Math.random().toString(36).slice(2);

let passed = 0, failed = 0;
function check(name, cond, extra = "") {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + (extra ? " :: " + extra : "")); }
}

async function connect(mock, mode, extraEnv = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: {
      PATH: process.env.PATH,
      WIKIGO_URL: mock.url,
      WIKIGO_MODE: mode,
      WIKIGO_USER: mode === "write" ? "editor" : "viewer",
      WIKIGO_PASSWORD: mode === "write" ? PW_EDITOR : PW_VIEWER,
      ...extraEnv,
    },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (d) => { stderr += d.toString(); });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return { client, transport, stderr: () => stderr };
}

const text = (r) => r.content.map((c) => c.text).join("\n");

const mock = await startMock({
  users: {
    viewer: { password: PW_VIEWER, role: "viewer" },
    editor: { password: PW_EDITOR, role: "editor" },
    admin: { password: PW_ADMIN, role: "admin" },
  },
});


console.log("== Parser (documents/list and home page in search)");
check("documents:null becomes the home page", JSON.stringify(normalizeDocumentList({ success: true, documents: null })) === JSON.stringify([{ path: "/", title: "Home" }]));
check("documents:[] likewise", JSON.stringify(normalizeDocumentList({ success: true, documents: [] })) === JSON.stringify([{ path: "/", title: "Home" }]));
const listed = normalizeDocumentList({ success: true, documents: [{ title: "Proxy", path: "/guides/proxy" }] });
check("existing pages plus home page", listed.length === 2 && listed[0].path === "/" && listed[1].path === "/guides/proxy", JSON.stringify(listed));
check("success false -> null", normalizeDocumentList({ success: false, documents: null }) === null);
const homeHits = mergeHomeSearchResult([], "Welcome", "# Home\n\nWelcome to the wiki.\n");
check("search adds the home page", homeHits.length === 1 && homeHits[0].path === "/" && homeHits[0].title === "Home", JSON.stringify(homeHits));
check("search stays empty when the home page does not match", mergeHomeSearchResult([], "LeoMoon", "# Home\n\nWelcome to the wiki.\n").length === 0);
check("existing API hit for / is not duplicated", mergeHomeSearchResult([{ title: "Home", path: "/", excerpt: "x" }], "Welcome", "# Home\n\nWelcome to the wiki.\n").length === 1);

console.log("== wikigo (read)");
const r = await connect(mock, "read");
const tools = (await r.client.listTools()).tools.map((t) => t.name).sort();
check("read mode tools only", JSON.stringify(tools) === JSON.stringify(["add_comment", "list_comments", "list_pages", "read_comment", "read_page", "search_pages"]), tools.join(","));

let res = await r.client.callTool({ name: "list_pages", arguments: {} });
let data = JSON.parse(text(res));
check("list_pages returns 4 pages", data.pages.length === 4, JSON.stringify(data));
check("list_pages from sidebar", data.source.startsWith("sidebar"));
check("list_pages includes /guides/proxy", data.pages.some((p) => p.path === "/guides/proxy" && p.title === "Proxy"));

res = await r.client.callTool({ name: "read_page", arguments: { path: "/guides/proxy" } });
data = JSON.parse(text(res));
check("read_page viewer: converted from HTML", data.format === "markdown-from-html");
check("read_page viewer: heading", data.markdown.includes("# Proxy"), data.markdown);
check("read_page viewer: table", /\|\s*A\s*\|\s*B\s*\|/.test(data.markdown), data.markdown);

res = await r.client.callTool({ name: "read_page", arguments: { path: "guides" } });
data = JSON.parse(text(res));
check("read_page without a leading slash", data.path === "/guides");

res = await r.client.callTool({ name: "read_page", arguments: { path: "/does-not-exist" } });
check("read_page unknown -> error", res.isError === true && /not found/i.test(text(res)), text(res));

for (const bad of ["/../etc", "/a/../../b", "/a//b", "..", "/a\\b", "/a?b", "/%2e%2e/x"]) {
  res = await r.client.callTool({ name: "read_page", arguments: { path: bad } });
  check(`path rejected: ${bad}`, res.isError === true && /Invalid path/.test(text(res)), text(res));
}

res = await r.client.callTool({ name: "search_pages", arguments: { query: "proxy" } });
data = JSON.parse(text(res));
check("search_pages finds Proxy", data.some((x) => x.path === "/guides/proxy"), JSON.stringify(data));

res = await r.client.callTool({ name: "search_pages", arguments: { query: "Welcome" } });
data = JSON.parse(text(res));
check("search_pages finds the home page (not in the API index)", data.some((x) => x.path === "/" && x.title === "Home"), JSON.stringify(data));

res = await r.client.callTool({ name: "search_pages", arguments: { query: "xyzdoesnotexist" } });
data = JSON.parse(text(res));
check("search_pages with no hits stays empty", Array.isArray(data) && data.length === 0, JSON.stringify(data));

// Comments: any authenticated account may add and list (Wiki-Go viewer role included).
res = await r.client.callTool({ name: "list_comments", arguments: { path: "/guides/proxy" } });
data = JSON.parse(text(res));
check("list_comments starts empty", !res.isError && data.path === "/guides/proxy" && Array.isArray(data.comments) && data.comments.length === 0, text(res));
check("list_comments used pages path, not homepage alias", mock.log.some((l) => l === "GET /api/comments/guides/proxy"), mock.log.slice(-5).join(" | "));

res = await r.client.callTool({ name: "add_comment", arguments: { path: "/guides/proxy", content: "Page outdated, see ticket 279." } });
check("add_comment as viewer", !res.isError && JSON.parse(text(res)).added === true, text(res));
check("add_comment posted to /api/comments/add/guides/proxy", mock.log.some((l) => l === "POST /api/comments/add/guides/proxy"), mock.log.slice(-5).join(" | "));

res = await r.client.callTool({ name: "list_comments", arguments: { path: "/guides/proxy" } });
data = JSON.parse(text(res));
check("list_comments returns the new comment", data.comments.length === 1 && data.comments[0].author === "viewer" && data.comments[0].content === "Page outdated, see ticket 279.", JSON.stringify(data));
check("list_comments has an id and timestamp", /^\d{14}_viewer\.md$/.test(data.comments[0].id) && typeof data.comments[0].timestamp === "string", JSON.stringify(data));
const viewerCommentId = data.comments[0].id;

res = await r.client.callTool({ name: "read_comment", arguments: { path: "/guides/proxy", comment_id: viewerCommentId } });
data = JSON.parse(text(res));
check("read_comment returns the same comment", !res.isError && data.comment.id === viewerCommentId && data.comment.content.includes("ticket 279"), text(res));

res = await r.client.callTool({ name: "read_comment", arguments: { path: "/guides/proxy", comment_id: "20260101000099_missing.md" } });
check("read_comment unknown id -> error", res.isError === true && /not found/i.test(text(res)), text(res));

res = await r.client.callTool({ name: "read_comment", arguments: { path: "/guides/proxy", comment_id: "../secret.md" } });
check("read_comment rejects a path-like id", res.isError === true && /Invalid comment id/.test(text(res)), text(res));

res = await r.client.callTool({ name: "add_comment", arguments: { path: "/guides/proxy", content: "   " } });
check("add_comment empty content -> error", res.isError === true && /empty/i.test(text(res)), text(res));

res = await r.client.callTool({ name: "add_comment", arguments: { path: "/", content: "Home note" } });
check("add_comment on the home page", !res.isError, text(res));
check("home comments use pages/home", mock.log.some((l) => l === "POST /api/comments/add/pages/home"), mock.log.slice(-8).join(" | "));

res = await r.client.callTool({ name: "list_comments", arguments: { path: "/" } });
data = JSON.parse(text(res));
check("list_comments on the home page", !res.isError && data.path === "/" && data.comments.some((c) => c.content === "Home note"), text(res));
check("list home comments used pages/home", mock.log.some((l) => l === "GET /api/comments/pages/home"), mock.log.slice(-5).join(" | "));

res = await r.client.callTool({ name: "add_comment", arguments: { path: "/does-not-exist", content: "nope" } });
check("add_comment missing page -> error", res.isError === true && /not found/i.test(text(res)), text(res));

res = await r.client.callTool({ name: "delete_comment", arguments: { path: "/guides/proxy", comment_id: viewerCommentId } });
check("delete_comment is not available in read mode", res.isError === true, text(res));

mock.setDisableComments(true);
res = await r.client.callTool({ name: "list_comments", arguments: { path: "/guides/proxy" } });
data = JSON.parse(text(res));
check("list_comments when comments are disabled is empty", !res.isError && data.comments.length === 0, text(res));
res = await r.client.callTool({ name: "add_comment", arguments: { path: "/guides/proxy", content: "blocked" } });
check("add_comment when comments are disabled -> error", res.isError === true && /disabled/i.test(text(res)), text(res));
mock.setDisableComments(false);

res = await r.client.callTool({ name: "list_comments", arguments: { path: "/guides/proxy" } });
data = JSON.parse(text(res));
check("comments remain after re-enabling", data.comments.length === 1, JSON.stringify(data));

// Session expires -> automatic re-login
mock.expireAllSessions();
res = await r.client.callTool({ name: "search_pages", arguments: { query: "proxy" } });
check("re-login after session expiry (redirect to /login)", !res.isError, text(res));
mock.failNext(1);
res = await r.client.callTool({ name: "search_pages", arguments: { query: "proxy" } });
check("re-login after 401", !res.isError, text(res));

check("no password in stderr (read)", !r.stderr().includes(PW_VIEWER) && !r.stderr().includes(PW_EDITOR));
await r.client.close();

console.log("== wikigo-write (write)");
const w = await connect(mock, "write");
const wtools = (await w.client.listTools()).tools.map((t) => t.name).sort();
check("tools include write operations", JSON.stringify(wtools) === JSON.stringify(["add_comment", "create_page", "delete_comment", "delete_page", "list_comments", "list_pages", "move_page", "read_comment", "read_page", "save_page", "search_pages"]), wtools.join(","));

res = await w.client.callTool({ name: "list_pages", arguments: {} });
data = JSON.parse(text(res));
check("list_pages editor via API", data.source === "api/documents/list" && data.pages.length === 4, JSON.stringify(data));

const snapshot = new Map(mock.docs);
for (const k of [...mock.docs.keys()]) if (k !== "/") mock.docs.delete(k);
res = await w.client.callTool({ name: "list_pages", arguments: {} });
data = JSON.parse(text(res));
check("list_pages editor with documents:null", data.source === "api/documents/list" && data.pages.length === 1 && data.pages[0].path === "/" && data.pages[0].title === "Home", JSON.stringify(data));
mock.docs.clear();
for (const [k, v] of snapshot) mock.docs.set(k, v);

res = await w.client.callTool({ name: "read_page", arguments: { path: "/guides/proxy" } });
data = JSON.parse(text(res));
check("read_page editor: source", data.format === "markdown-source" && data.markdown === mock.docs.get("/guides/proxy"));

res = await w.client.callTool({ name: "create_page", arguments: { path: "/notes/new", title: "New", content: "# New\n\nHello **World**\n" } });
check("create_page", !res.isError && mock.docs.get("/notes/new") === "# New\n\nHello **World**\n", text(res));

res = await w.client.callTool({ name: "create_page", arguments: { path: "/notes/new", title: "New" } });
check("create_page duplicate -> error 409", res.isError === true && /already exists/.test(text(res)), text(res));

res = await w.client.callTool({ name: "save_page", arguments: { path: "/notes/new", markdown: "# New\n\nChanged\n" } });
check("save_page", !res.isError && mock.docs.get("/notes/new") === "# New\n\nChanged\n", text(res));

res = await w.client.callTool({ name: "save_page", arguments: { path: "/notes/missing", markdown: "x" } });
check("save_page missing page -> error, does not create it", res.isError === true && !mock.docs.has("/notes/missing"), text(res));

res = await w.client.callTool({ name: "move_page", arguments: { source_path: "/notes/new", target_parent: "/guides" } });
check("move_page", !res.isError && mock.docs.has("/guides/new") && !mock.docs.has("/notes/new"), text(res));

res = await w.client.callTool({ name: "move_page", arguments: { source_path: "/guides/new", new_slug: "bad/slug" } });
check("move_page with invalid slug -> error", res.isError === true, text(res));

res = await w.client.callTool({ name: "delete_page", arguments: { path: "/guides/new" } });
check("delete_page", !res.isError && !mock.docs.has("/guides/new"), text(res));

res = await w.client.callTool({ name: "delete_page", arguments: { path: "/" } });
check("delete home page -> error", res.isError === true, text(res));

res = await w.client.callTool({ name: "add_comment", arguments: { path: "/docs/example", content: "Editor note" } });
check("add_comment as editor", !res.isError, text(res));
res = await w.client.callTool({ name: "list_comments", arguments: { path: "/docs/example" } });
data = JSON.parse(text(res));
const editorCommentId = data.comments[0].id;
check("list_comments as editor sees the note", data.comments[0].author === "editor" && data.comments[0].content === "Editor note", JSON.stringify(data));

res = await w.client.callTool({ name: "delete_comment", arguments: { path: "/docs/example", comment_id: editorCommentId } });
check("delete_comment as editor -> 403 admin required", res.isError === true && /Admin privileges required/i.test(text(res)), text(res));
check("editor delete did not remove the comment", (mock.comments.get("/docs/example") || []).some((c) => c.ID === editorCommentId));
await w.client.close();

const a = await connect(mock, "write", { WIKIGO_USER: "admin", WIKIGO_PASSWORD: PW_ADMIN });
res = await a.client.callTool({ name: "delete_comment", arguments: { path: "/docs/example", comment_id: editorCommentId } });
check("delete_comment as admin", !res.isError && JSON.parse(text(res)).deleted === true, text(res));
check("admin delete used the comment API path", mock.log.some((l) => l === `DELETE /api/comments/delete/docs/example/${editorCommentId}`), mock.log.slice(-5).join(" | "));
res = await a.client.callTool({ name: "list_comments", arguments: { path: "/docs/example" } });
data = JSON.parse(text(res));
check("list_comments after admin delete is empty", data.comments.length === 0, JSON.stringify(data));
res = await a.client.callTool({ name: "delete_comment", arguments: { path: "/docs/example", comment_id: editorCommentId } });
check("delete_comment missing comment -> error", res.isError === true, text(res));
res = await a.client.callTool({ name: "delete_comment", arguments: { path: "/", comment_id: "20260101000001_admin.md" } });
// Still must hit pages/home even when the comment is missing.
check("delete_comment on the home page uses pages/home", mock.log.some((l) => l.startsWith("DELETE /api/comments/delete/pages/home/")), mock.log.slice(-5).join(" | "));
check("no password in stderr (admin)", !a.stderr().includes(PW_ADMIN) && !a.stderr().includes(PW_EDITOR) && !a.stderr().includes(PW_VIEWER));
await a.client.close();

console.log("== Error cases");
const bad = await connect(mock, "read", { WIKIGO_PASSWORD: "wrong-" + PW_VIEWER });
const before = mock.loginAttempts();
res = await bad.client.callTool({ name: "search_pages", arguments: { query: "x" } });
check("wrong password -> error", res.isError === true && /Wiki-Go login failed/.test(text(res)), text(res));
check("error message has no password", !text(res).includes(PW_VIEWER) && !text(res).includes("wrong-"));
res = await bad.client.callTool({ name: "search_pages", arguments: { query: "x" } });
check("no second login attempt during the backoff", mock.loginAttempts() === before + 1, `attempts: ${mock.loginAttempts() - before}`);
check("no password in stderr", !bad.stderr().includes(PW_VIEWER));
await bad.client.close();

const nourl = await connect(mock, "read", { WIKIGO_URL: "" });
res = await nourl.client.callTool({ name: "list_pages", arguments: {} });
check("missing URL -> error", res.isError === true && /WIKIGO_URL/.test(text(res)), text(res));
await nourl.client.close();

const down = await connect(mock, "read", { WIKIGO_URL: "http://127.0.0.1:9" });
res = await down.client.callTool({ name: "list_pages", arguments: {} });
check("wiki not reachable -> error", res.isError === true && /not reachable/.test(text(res)), text(res));
await down.client.close();

await mock.close();
console.log(`\nResult: ${passed} ok, ${failed} failed`);
process.exit(failed ? 1 : 0);

// End-to-End-Test: startet den Mock und den MCP-Server als Kindprozess (stdio).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMock } from "./mock-wikigo.mjs";
import { mergeHomeSearchResult, normalizeDocumentList } from "../wiki-parse.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, "..", "server.mjs");
const PW_BOTS = "pw-bots-" + Math.random().toString(36).slice(2);
const PW_LUCKY = "pw-lucky-" + Math.random().toString(36).slice(2);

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
      WIKIGO_BOTS_USER: "bots",
      WIKIGO_BOTS_PASSWORD: PW_BOTS,
      WIKIGO_LUCKY_USER: "lucky",
      WIKIGO_LUCKY_PASSWORD: PW_LUCKY,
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
  users: { bots: { password: PW_BOTS, role: "viewer" }, lucky: { password: PW_LUCKY, role: "editor" } },
});


console.log("== Parser (documents/list und Startseite in der Suche)");
check("documents:null wird zur Startseite", JSON.stringify(normalizeDocumentList({ success: true, documents: null })) === JSON.stringify([{ path: "/", title: "Startseite" }]));
check("documents:[] ebenfalls", JSON.stringify(normalizeDocumentList({ success: true, documents: [] })) === JSON.stringify([{ path: "/", title: "Startseite" }]));
const listed = normalizeDocumentList({ success: true, documents: [{ title: "NPM", path: "/netzwerk/npm" }] });
check("bestehende Seiten plus Startseite", listed.length === 2 && listed[0].path === "/" && listed[1].path === "/netzwerk/npm", JSON.stringify(listed));
check("success false -> null", normalizeDocumentList({ success: false, documents: null }) === null);
const homeHits = mergeHomeSearchResult([], "Willkommen", "# Startseite\n\nWillkommen im Wiki.\n");
check("Suche ergaenzt die Startseite", homeHits.length === 1 && homeHits[0].path === "/" && homeHits[0].title === "Startseite", JSON.stringify(homeHits));
check("Suche ohne Treffer auf der Startseite bleibt leer", mergeHomeSearchResult([], "LeoMoon", "# Startseite\n\nWillkommen im Wiki.\n").length === 0);
check("vorhandener API-Treffer / wird nicht verdoppelt", mergeHomeSearchResult([{ title: "Home", path: "/", excerpt: "x" }], "Willkommen", "# Startseite\n\nWillkommen im Wiki.\n").length === 1);

console.log("== wikigo (read, Konto bots)");
const r = await connect(mock, "read");
const tools = (await r.client.listTools()).tools.map((t) => t.name).sort();
check("Tools nur lesend", JSON.stringify(tools) === JSON.stringify(["list_pages", "read_page", "search_pages"]), tools.join(","));

let res = await r.client.callTool({ name: "list_pages", arguments: {} });
let data = JSON.parse(text(res));
check("list_pages liefert 4 Seiten", data.pages.length === 4, JSON.stringify(data));
check("list_pages aus Seitenleiste", data.quelle.startsWith("Seitenleiste"));
check("list_pages enthaelt /netzwerk/npm", data.pages.some((p) => p.path === "/netzwerk/npm" && p.title === "NPM"));

res = await r.client.callTool({ name: "read_page", arguments: { path: "/netzwerk/npm" } });
data = JSON.parse(text(res));
check("read_page Viewer: aus HTML gewandelt", data.format === "markdown-aus-html");
check("read_page Viewer: Ueberschrift", data.markdown.includes("# NPM"), data.markdown);
check("read_page Viewer: Tabelle", /\|\s*A\s*\|\s*B\s*\|/.test(data.markdown), data.markdown);

res = await r.client.callTool({ name: "read_page", arguments: { path: "netzwerk" } });
data = JSON.parse(text(res));
check("read_page ohne fuehrenden Schraegstrich", data.path === "/netzwerk");

res = await r.client.callTool({ name: "read_page", arguments: { path: "/gibt-es-nicht" } });
check("read_page unbekannt -> Fehler", res.isError === true && /nicht gefunden/.test(text(res)), text(res));

for (const bad of ["/../etc", "/a/../../b", "/a//b", "..", "/a\\b", "/a?b", "/%2e%2e/x"]) {
  res = await r.client.callTool({ name: "read_page", arguments: { path: bad } });
  check(`Pfad abgelehnt: ${bad}`, res.isError === true && /Ungueltiger Pfad/.test(text(res)), text(res));
}

res = await r.client.callTool({ name: "search_pages", arguments: { query: "proxy" } });
data = JSON.parse(text(res));
check("search_pages findet NPM", data.some((x) => x.path === "/netzwerk/npm"), JSON.stringify(data));

res = await r.client.callTool({ name: "search_pages", arguments: { query: "Willkommen" } });
data = JSON.parse(text(res));
check("search_pages findet die Startseite (nicht im API-Index)", data.some((x) => x.path === "/" && x.title === "Startseite"), JSON.stringify(data));

res = await r.client.callTool({ name: "search_pages", arguments: { query: "xyzgibtsnicht" } });
data = JSON.parse(text(res));
check("search_pages ohne Treffer bleibt leer", Array.isArray(data) && data.length === 0, JSON.stringify(data));

// Session laeuft ab -> automatische Neuanmeldung
mock.expireAllSessions();
res = await r.client.callTool({ name: "search_pages", arguments: { query: "proxy" } });
check("nach Session-Ablauf (Weiterleitung /login) neu angemeldet", !res.isError, text(res));
mock.failNext(1);
res = await r.client.callTool({ name: "search_pages", arguments: { query: "proxy" } });
check("nach 401 neu angemeldet", !res.isError, text(res));

check("kein Passwort in stderr (read)", !r.stderr().includes(PW_BOTS) && !r.stderr().includes(PW_LUCKY));
await r.client.close();

console.log("== wikigo-write (write, Konto lucky)");
const w = await connect(mock, "write");
const wtools = (await w.client.listTools()).tools.map((t) => t.name).sort();
check("Tools inkl. Schreiben", JSON.stringify(wtools) === JSON.stringify(["create_page", "delete_page", "list_pages", "move_page", "read_page", "save_page", "search_pages"]), wtools.join(","));

res = await w.client.callTool({ name: "list_pages", arguments: {} });
data = JSON.parse(text(res));
check("list_pages Editor ueber API", data.quelle === "api/documents/list" && data.pages.length === 4, JSON.stringify(data));

const snapshot = new Map(mock.docs);
for (const k of [...mock.docs.keys()]) if (k !== "/") mock.docs.delete(k);
res = await w.client.callTool({ name: "list_pages", arguments: {} });
data = JSON.parse(text(res));
check("list_pages Editor bei documents:null", data.quelle === "api/documents/list" && data.pages.length === 1 && data.pages[0].path === "/" && data.pages[0].title === "Startseite", JSON.stringify(data));
mock.docs.clear();
for (const [k, v] of snapshot) mock.docs.set(k, v);

res = await w.client.callTool({ name: "read_page", arguments: { path: "/netzwerk/npm" } });
data = JSON.parse(text(res));
check("read_page Editor: Quelltext", data.format === "markdown-quelle" && data.markdown === mock.docs.get("/netzwerk/npm"));

res = await w.client.callTool({ name: "create_page", arguments: { path: "/meta/neu", title: "Neu", content: "# Neu\n\nHallo **Welt**\n" } });
check("create_page", !res.isError && mock.docs.get("/meta/neu") === "# Neu\n\nHallo **Welt**\n", text(res));

res = await w.client.callTool({ name: "create_page", arguments: { path: "/meta/neu", title: "Neu" } });
check("create_page doppelt -> Fehler 409", res.isError === true && /existiert schon/.test(text(res)), text(res));

res = await w.client.callTool({ name: "save_page", arguments: { path: "/meta/neu", markdown: "# Neu\n\nGeaendert\n" } });
check("save_page", !res.isError && mock.docs.get("/meta/neu") === "# Neu\n\nGeaendert\n", text(res));

res = await w.client.callTool({ name: "save_page", arguments: { path: "/meta/fehlt", markdown: "x" } });
check("save_page auf fehlende Seite -> Fehler, legt nichts an", res.isError === true && !mock.docs.has("/meta/fehlt"), text(res));

res = await w.client.callTool({ name: "move_page", arguments: { source_path: "/meta/neu", target_parent: "/netzwerk" } });
check("move_page", !res.isError && mock.docs.has("/netzwerk/neu") && !mock.docs.has("/meta/neu"), text(res));

res = await w.client.callTool({ name: "move_page", arguments: { source_path: "/netzwerk/neu", new_slug: "boese/slug" } });
check("move_page mit ungueltigem Slug -> Fehler", res.isError === true, text(res));

res = await w.client.callTool({ name: "delete_page", arguments: { path: "/netzwerk/neu" } });
check("delete_page", !res.isError && !mock.docs.has("/netzwerk/neu"), text(res));

res = await w.client.callTool({ name: "delete_page", arguments: { path: "/" } });
check("Startseite loeschen -> Fehler", res.isError === true, text(res));
await w.client.close();

console.log("== Fehlerfaelle");
const bad = await connect(mock, "read", { WIKIGO_BOTS_PASSWORD: "falsch-" + PW_BOTS });
const before = mock.loginAttempts();
res = await bad.client.callTool({ name: "search_pages", arguments: { query: "x" } });
check("falsches Passwort -> Fehler", res.isError === true && /Anmeldung bei Wiki-Go fehlgeschlagen/.test(text(res)), text(res));
check("Fehlermeldung ohne Passwort", !text(res).includes(PW_BOTS) && !text(res).includes("falsch-"));
res = await bad.client.callTool({ name: "search_pages", arguments: { query: "x" } });
check("kein zweiter Login-Versuch innerhalb der Sperrzeit", mock.loginAttempts() === before + 1, `Versuche: ${mock.loginAttempts() - before}`);
check("kein Passwort in stderr", !bad.stderr().includes(PW_BOTS));
await bad.client.close();

const nourl = await connect(mock, "read", { WIKIGO_URL: "" });
res = await nourl.client.callTool({ name: "list_pages", arguments: {} });
check("fehlende URL -> Fehler", res.isError === true && /WIKIGO_URL/.test(text(res)), text(res));
await nourl.client.close();

const down = await connect(mock, "read", { WIKIGO_URL: "http://127.0.0.1:9" });
res = await down.client.callTool({ name: "list_pages", arguments: {} });
check("Wiki nicht erreichbar -> Fehler", res.isError === true && /nicht erreichbar/.test(text(res)), text(res));
await down.client.close();

await mock.close();
console.log(`\nErgebnis: ${passed} ok, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);

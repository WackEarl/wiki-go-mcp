// HTTP-Client fuer Wiki-Go: Login per POST /api/login, Session-Cookie im Speicher,
// bei abgelaufener Session (401 bzw. Weiterleitung auf /login) einmal neu anmelden.
// Das Passwort wird nie geloggt und nie in Fehlermeldungen ausgegeben.

const TIMEOUT_MS = 20000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export class WikiGoError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "WikiGoError";
    this.status = status;
  }
}

// Pfad einer Wiki-Seite pruefen und vereinheitlichen: "/ordner/seite", Startseite "/".
export function normalizeDocPath(input) {
  if (typeof input !== "string") throw new WikiGoError("Pfad muss ein Text sein.");
  let p = input.trim();
  if (p === "" || p === "/") return "/";
  if (/[\u0000-\u001f\\?#]/.test(p)) throw new WikiGoError("Ungueltiger Pfad (Steuerzeichen, Backslash, ? oder #).");
  p = p.replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = p.split("/");
  for (const seg of segments) {
    let decoded;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      throw new WikiGoError("Ungueltiger Pfad (fehlerhafte Prozentkodierung).");
    }
    if (seg === "" || decoded.trim() === "" || decoded.trim() === "." || decoded.trim() === "..") {
      throw new WikiGoError("Ungueltiger Pfad (leeres Segment oder . / ..).");
    }
    if (decoded.includes("/") || decoded.includes("\\")) {
      throw new WikiGoError("Ungueltiger Pfad (kodierter Schraegstrich).");
    }
  }
  return "/" + segments.join("/");
}

function encodeDocPath(docPath) {
  if (docPath === "/") return "/";
  return "/" + docPath.slice(1).split("/").map(encodeURIComponent).join("/");
}

export class WikiGoClient {
  constructor({ baseUrl, username, password, account }) {
    this.account = account;
    this.username = username;
    this.password = password;
    this.baseUrl = null;
    this.configError = null;
    if (!baseUrl) this.configError = "WIKIGO_URL fehlt.";
    else {
      try {
        const url = new URL(baseUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          this.configError = "WIKIGO_URL muss mit http:// oder https:// beginnen.";
        } else {
          this.baseUrl = url.origin + url.pathname.replace(/\/+$/, "");
        }
      } catch {
        this.configError = "WIKIGO_URL ist keine gueltige URL.";
      }
    }
    if (!this.configError && (!username || !password)) {
      this.configError = `Zugangsdaten fuer das Konto ${account} fehlen (Umgebungsvariablen pruefen).`;
    }
    this.cookie = null;
    this.loginPromise = null;
    this.loginBlockedUntil = 0;
  }

  url(path) {
    return this.baseUrl + path;
  }

  async login() {
    if (this.configError) throw new WikiGoError(this.configError);
    if (this.loginPromise) return this.loginPromise;
    if (Date.now() < this.loginBlockedUntil) {
      throw new WikiGoError(
        `Anmeldung fuer Konto ${this.account} ist nach einem Fehlversuch vorerst gesperrt (Schutz vor Login-Sperre in Wiki-Go).`,
      );
    }
    this.loginPromise = this.doLogin().finally(() => {
      this.loginPromise = null;
    });
    return this.loginPromise;
  }

  async doLogin() {
    let res;
    try {
      res = await fetch(this.url("/api/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ username: this.username, password: this.password, keepLoggedIn: false }),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new WikiGoError(`Wiki-Go nicht erreichbar (${err?.name ?? "Fehler"}).`);
    }
    const text = await readBody(res);
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    if (res.status === 429) {
      this.loginBlockedUntil = Date.now() + 10 * 60 * 1000;
      throw new WikiGoError(`Anmeldung fuer Konto ${this.account} gesperrt (HTTP 429, zu viele Fehlversuche).`, 429);
    }
    if (res.status !== 200 || !body || body.success !== true) {
      // Nach einem Fehlschlag 60 s keine neue Anmeldung, damit das Konto/die IP nicht gesperrt wird.
      this.loginBlockedUntil = Date.now() + 60 * 1000;
      throw new WikiGoError(
        `Anmeldung bei Wiki-Go fehlgeschlagen fuer Konto ${this.account} (HTTP ${res.status}). Benutzername und Passwort in den Template-Feldern pruefen.`,
        res.status,
      );
    }
    const token = extractCookie(res, "session_token");
    if (!token) throw new WikiGoError("Anmeldung ohne Session-Cookie beantwortet.");
    this.cookie = `session_token=${token}`;
  }

  // Fuehrt eine Anfrage mit Session aus; bei abgelaufener Session einmal neu anmelden.
  async request(method, path, { body, contentType, accept } = {}) {
    if (!this.cookie) await this.login();
    let res = await this.send(method, path, { body, contentType, accept });
    let text = await readBody(res);
    if (isSessionExpired(res, text)) {
      this.cookie = null;
      await this.login();
      res = await this.send(method, path, { body, contentType, accept });
      text = await readBody(res);
      if (isSessionExpired(res, text)) {
        throw new WikiGoError(`Nicht angemeldet (HTTP ${res.status}) auch nach erneuter Anmeldung.`, res.status);
      }
    }
    return { status: res.status, text, contentType: res.headers.get("content-type") || "" };
  }

  async send(method, path, { body, contentType, accept }) {
    const headers = { Cookie: this.cookie ?? "", Accept: accept ?? "*/*" };
    if (contentType) headers["Content-Type"] = contentType;
    try {
      return await fetch(this.url(path), {
        method,
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new WikiGoError(`Wiki-Go nicht erreichbar (${err?.name ?? "Fehler"}).`);
    }
  }

  encodePath(prefix, docPath) {
    return prefix + encodeDocPath(docPath);
  }
}

// Wiki-Go antwortet mit 401 auch, wenn die Rolle nicht reicht (angemeldet, aber z. B. nur Viewer).
// Nur eine fehlende Sitzung ("Unauthorized" ohne Zusatz bzw. Weiterleitung auf /login) loest eine Neuanmeldung aus.
function isSessionExpired(res, text) {
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location") || "";
    return /\/login(\?|$)/.test(location);
  }
  if (res.status !== 401) return false;
  return !/editor|admin|access required/i.test(text || "");
}

function extractCookie(res, name) {
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const c of cookies) {
    const m = c.match(new RegExp(`^\\s*${name}=([^;]*)`));
    if (m && m[1]) return m[1];
  }
  return null;
}

async function readBody(res) {
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BODY_BYTES) throw new WikiGoError("Antwort von Wiki-Go ist zu gross.");
  return buf.toString("utf8");
}

export function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch {
    throw new WikiGoError(`${what}: Antwort ist kein JSON.`);
  }
}

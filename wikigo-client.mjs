// HTTP client for Wiki-Go: sign in with POST /api/login, keep the session cookie in memory,
// and sign in once more if the session expires (401 or a redirect to /login).
// The password is never logged and never included in error messages.

const TIMEOUT_MS = 20000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export class WikiGoError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "WikiGoError";
    this.status = status;
  }
}

// Normalize and validate a wiki page path: "/folder/page", home page "/".
export function normalizeDocPath(input) {
  if (typeof input !== "string") throw new WikiGoError("Path must be a string.");
  let p = input.trim();
  if (p === "" || p === "/") return "/";
  if (/[\u0000-\u001f\\?#]/.test(p)) throw new WikiGoError("Invalid path (control characters, backslash, ? or #).");
  p = p.replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = p.split("/");
  for (const seg of segments) {
    let decoded;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      throw new WikiGoError("Invalid path (malformed percent-encoding).");
    }
    if (seg === "" || decoded.trim() === "" || decoded.trim() === "." || decoded.trim() === "..") {
      throw new WikiGoError("Invalid path (empty segment or . / ..).");
    }
    if (decoded.includes("/") || decoded.includes("\\")) {
      throw new WikiGoError("Invalid path (encoded slash).");
    }
  }
  return "/" + segments.join("/");
}

function encodeDocPath(docPath) {
  if (docPath === "/") return "/";
  return "/" + docPath.slice(1).split("/").map(encodeURIComponent).join("/");
}

export class WikiGoClient {
  constructor({ baseUrl, username, password }) {
    this.username = username;
    this.password = password;
    this.baseUrl = null;
    this.configError = null;
    if (!baseUrl) this.configError = "WIKIGO_URL is missing.";
    else {
      try {
        const url = new URL(baseUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          this.configError = "WIKIGO_URL must start with http:// or https://.";
        } else {
          this.baseUrl = url.origin + url.pathname.replace(/\/+$/, "");
        }
      } catch {
        this.configError = "WIKIGO_URL is not a valid URL.";
      }
    }
    if (!this.configError && (!username || !password)) {
      this.configError = "WIKIGO_USER or WIKIGO_PASSWORD is missing.";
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
        "Login is temporarily blocked after a failed attempt (to avoid a Wiki-Go lockout).",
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
      throw new WikiGoError(`Wiki-Go is not reachable (${err?.name ?? "Error"}).`);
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
      throw new WikiGoError("Login blocked (HTTP 429, too many failed attempts).", 429);
    }
    if (res.status !== 200 || !body || body.success !== true) {
      // After a failure, do not try again for 60s so the account or IP is not locked out.
      this.loginBlockedUntil = Date.now() + 60 * 1000;
      throw new WikiGoError(
        `Wiki-Go login failed (HTTP ${res.status}). Check WIKIGO_USER and WIKIGO_PASSWORD.`,
        res.status,
      );
    }
    const token = extractCookie(res, "session_token");
    if (!token) throw new WikiGoError("Login response did not include a session cookie.");
    this.cookie = `session_token=${token}`;
  }

  // Send a request with the session; if the session has expired, sign in once and retry.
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
        throw new WikiGoError(`Not signed in (HTTP ${res.status}) even after a new login.`, res.status);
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
      throw new WikiGoError(`Wiki-Go is not reachable (${err?.name ?? "Error"}).`);
    }
  }

  encodePath(prefix, docPath) {
    return prefix + encodeDocPath(docPath);
  }
}

// Wiki-Go also returns 401 when the role is not sufficient (signed in, but e.g. only a viewer).
// Only a missing session ("Unauthorized" without that extra text, or a redirect to /login) triggers a new login.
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
  if (buf.length > MAX_BODY_BYTES) throw new WikiGoError("Wiki-Go response is too large.");
  return buf.toString("utf8");
}

export function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch {
    throw new WikiGoError(`${what}: response is not JSON.`);
  }
}

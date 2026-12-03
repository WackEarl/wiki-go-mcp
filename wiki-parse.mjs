// Hilfen fuer Wiki-Go-Antworten.
// Suche und documents/list folgen leomoon-studios/wiki-go 1.9.7
// (internal/handlers/search.go, internal/handlers/files.go).

export function parseSearchQuery(query) {
  let rest = String(query ?? "");
  const terms = { exactPhrases: [], includeWords: [], excludeWords: [] };

  let exactCount = 0;
  for (const ch of rest) if (ch === '"') exactCount++;
  if (exactCount >= 2) {
    for (;;) {
      const start = rest.indexOf('"');
      if (start === -1) break;
      const end = rest.indexOf('"', start + 1);
      if (end === -1) break;
      const phrase = rest.slice(start + 1, end);
      if (phrase) terms.exactPhrases.push(phrase.toLowerCase());
      rest = rest.slice(0, start) + rest.slice(end + 1);
    }
  }

  const words = rest.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const word = words[i].toLowerCase();
    if (word === "not" && i + 1 < words.length) {
      terms.excludeWords.push(words[i + 1].toLowerCase());
      i++;
    } else if (word === "and") {
      continue;
    } else {
      terms.includeWords.push(word);
    }
  }
  return terms;
}

export function matchContent(content, terms) {
  const text = String(content ?? "").toLowerCase();
  for (const phrase of terms.exactPhrases) {
    if (!text.includes(phrase)) return false;
  }
  for (const word of terms.includeWords) {
    if (!text.includes(word)) return false;
  }
  for (const word of terms.excludeWords) {
    if (text.includes(word)) return false;
  }
  return true;
}

export function extractTitleFromMarkdown(markdown) {
  const lines = String(markdown ?? "").split("\n");
  for (const line of lines) {
    if (line.startsWith("# ")) {
      const title = line.slice(2).trim();
      return title || "Untitled";
    }
  }
  return "Untitled";
}

export function extractExcerpt(content, terms) {
  const excerptLength = 200;
  const text = String(content ?? "").toLowerCase();
  let matchIndex = 0;
  if (terms.exactPhrases.length) {
    for (const phrase of terms.exactPhrases) {
      const idx = text.indexOf(phrase);
      if (idx !== -1) { matchIndex = idx; break; }
    }
  } else if (terms.includeWords.length) {
    for (const word of terms.includeWords) {
      const idx = text.indexOf(word);
      if (idx !== -1) { matchIndex = idx; break; }
    }
  }
  let start = matchIndex - excerptLength / 2;
  if (start < 0) start = 0;
  let end = start + excerptLength;
  if (end > text.length) end = text.length;
  let excerpt = text.slice(start, end);
  if (start > 0) {
    const idx = excerpt.indexOf(" ");
    if (idx !== -1) excerpt = "..." + excerpt.slice(idx);
  }
  if (end < text.length) {
    const idx = excerpt.lastIndexOf(" ");
    if (idx !== -1) excerpt = excerpt.slice(0, idx) + "...";
  }
  return excerpt;
}

// Wiki-Go 1.9.7 serialisiert eine leere Slice als documents:null, nicht als [].
// Die Startseite liegt oft nicht in der Liste (Walk relativ "." / LogicalPath "/").
export function normalizeDocumentList(data) {
  if (!data || data.success !== true) return null;
  const raw = Array.isArray(data.documents) ? data.documents : [];
  const pages = [];
  for (const d of raw) {
    if (!d || typeof d.path !== "string" || !d.path) continue;
    pages.push({ path: d.path, title: typeof d.title === "string" && d.title ? d.title : "" });
  }
  if (!pages.some((p) => p.path === "/")) pages.unshift({ path: "/", title: "Startseite" });
  pages.sort((a, b) => a.path.localeCompare(b.path));
  return pages;
}

// Wiki-Go 1.9.7 searchDocumentPath schliesst die Startseite (Pfad "/") aus.
// Wenn der API-Treffer die Startseite nicht enthaelt, ergaenzen wir sie aus dem Inhalt.
export function mergeHomeSearchResult(results, query, homeMarkdown) {
  const pages = Array.isArray(results) ? results.slice() : [];
  if (pages.some((p) => p && p.path === "/")) return pages;
  if (!String(query ?? "").trim() || homeMarkdown == null) return pages;
  const terms = parseSearchQuery(query);
  if (!matchContent(homeMarkdown, terms)) return pages;
  pages.unshift({
    title: extractTitleFromMarkdown(homeMarkdown),
    path: "/",
    excerpt: extractExcerpt(homeMarkdown, terms),
  });
  return pages;
}

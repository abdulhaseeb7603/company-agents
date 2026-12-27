import { open } from "node:fs/promises";
import { constants } from "node:fs";

export type Evidence = {
  url: string;
  title: string;
  text: string;
  date?: string;
  source: string;
  company?: string;
  email?: string;
};

type Purpose = "pain" | "competitors" | "prospects";
type Options = { file?: string; limit?: number; purpose?: Purpose };
type Row = Record<string, unknown>;
type Feed = { name: string; url: URL; key: string; map: (data: Row) => Row | undefined };
const MAX_BYTES = 2 * 1024 * 1024;
const row = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function clean(input: unknown, length: number): string {
  if (typeof input !== "string") return "";
  return input
    .slice(0, length * 4)
    .replace(/<[^<>]{1,512}>/g, " ")
    .replace(
      /&(?:amp|quot|lt|gt|#x27|#x2F|#39|nbsp);/g,
      (entity) =>
        ({
          "&amp;": "&",
          "&quot;": '"',
          "&lt;": "<",
          "&gt;": ">",
          "&#x27;": "'",
          "&#x2F;": "/",
          "&#39;": "'",
          "&nbsp;": " ",
        })[entity] ?? entity,
    )
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, length);
}

// Never substitute the time of collection for a missing or impossible publication date.
function publicationDate(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[-+]\d\d:?\d\d))?$/.test(value)
  )
    return;
  const day = value.slice(0, 10);
  const time = Date.parse(value);
  if (
    !Number.isFinite(time) ||
    Date.parse(day) > Date.now() ||
    new Date(day).toISOString().slice(0, 10) !== day
  )
    return;
  return value;
}

function record(data: Row): Evidence {
  const title = clean(data.title, 240);
  const text = clean(data.text, 1800);
  if (!title || !text || typeof data.url !== "string" || data.url.length > 2048)
    throw new Error("Expected a source URL, title and excerpt");
  const link = URL.canParse(data.url) ? new URL(data.url) : null;
  if (!link || !["http:", "https:"].includes(link.protocol) || link.username || link.password)
    throw new Error("Expected an HTTP(S) URL without credentials");

  const item: Evidence = {
    url: link.href,
    title,
    text,
    source: clean(data.source, 80) || "Owner import",
  };
  const date = publicationDate(data.date);
  if (date) item.date = date;
  if (data.company !== undefined) {
    const company = clean(data.company, 160);
    if (!company) throw new Error("Invalid company");
    item.company = company;
  }
  if (data.email !== undefined) {
    if (
      typeof data.email !== "string" ||
      data.email.length > 254 ||
      !/^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(data.email)
    )
      throw new Error("Invalid business email");
    item.email = data.email;
  }
  return item;
}

function unique(rows: Evidence[], limit: number): Evidence[] {
  const seen = new Set<string>();
  const results: Evidence[] = [];
  for (const item of rows) {
    const key = new URL(item.url);
    for (const name of [...key.searchParams.keys()])
      if (/^(utm_|fbclid$|gclid$)/i.test(name)) key.searchParams.delete(name);
    key.searchParams.sort();
    // Normalize only the key. Keep the original URL with anchors and query for verification.
    key.hash = "";
    key.pathname = key.pathname.replace(/\/+$/, "");
    if (seen.has(key.href)) continue;
    seen.add(key.href);
    results.push(item);
    if (results.length >= limit) break;
  }
  return results;
}

async function imported(file: string): Promise<Evidence[]> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES)
      throw new Error("Expected a JSON file of at most 2 MiB");
    let data: unknown;
    try {
      data = JSON.parse(await handle.readFile("utf8"));
    } catch {
      throw new Error("Cannot read valid JSON from the evidence file");
    }
    if (!Array.isArray(data) || data.length > 1000)
      throw new Error("Expected a JSON array with up to 1000 evidence records");
    return data.map((item, i) => {
      try {
        if (!row(item)) throw new Error("Expected an object");
        if (item.date !== undefined && !publicationDate(item.date))
          throw new Error("Expected a valid date in YYYY-MM-DD or ISO 8601 format");
        return record(item);
      } catch (error) {
        throw new Error(`Evidence row ${i + 1}: ${(error as Error).message}`);
      }
    });
  } finally {
    await handle.close();
  }
}

function feeds(query: string, purpose: Purpose, limit: number): Feed[] {
  const competitors = purpose === "competitors";
  const buyers = purpose === "prospects";
  const sample = buyers ? Math.max(20, limit) : limit;
  const hn = new URL("https://hn.algolia.com/api/v1/" + (buyers ? "search_by_date" : "search"));
  hn.search = new URLSearchParams({
    query,
    tags: competitors ? "show_hn" : "(ask_hn,comment)",
    hitsPerPage: String(sample),
  }).toString();

  const github = new URL("https://api.github.com/search/" + (competitors ? "repositories" : "issues"));
  const qualifiers = competitors ? "archived:false" : "is:issue is:open is:public in:title,body";
  github.search = new URLSearchParams({
    q: query + " " + qualifiers,
    per_page: String(sample),
    ...(buyers ? { sort: "created" } : {}),
  }).toString();

  const available: Record<string, Feed> = {
    hn: {
      name: "Hacker News",
      url: hn,
      key: "hits",
      map: (data) =>
        typeof data.objectID === "string" && /^\d+$/.test(data.objectID)
          ? {
              url: "https://news.ycombinator.com/item?id=" + data.objectID,
              title: data.title ?? data.story_title,
              text: data.comment_text || data.story_text || data.title,
              date: data.created_at,
            }
          : undefined,
    },
    github: {
      name: competitors ? "GitHub repositories" : "GitHub issues",
      url: github,
      key: "items",
      map: (data) => ({
        url: data.html_url,
        title: competitors ? data.full_name : data.title,
        text: competitors ? data.description : data.body || data.title,
        date: data.created_at,
      }),
    },
  };

  const base = process.env.SEARXNG_URL;
  if (base) {
    const url = new URL(base);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error("SEARXNG_URL must be a plain HTTP(S) base URL");
    url.pathname = url.pathname.replace(/\/+$/, "") + "/search";
    const suffix = {
      pain: "manual workaround",
      competitors: "alternatives pricing",
      prospects: '"looking for"',
    };
    url.search = new URLSearchParams({ q: `${query} ${suffix[purpose]}`, format: "json" }).toString();
    available.searxng = {
      name: "SearXNG",
      url,
      key: "results",
      map: (data) => ({
        url: data.url,
        title: data.title,
        text: data.content,
        date: data.publishedDate,
      }),
    };
  }
  const configured = process.env.RESEARCH_SOURCES ?? (base ? "searxng,hn,github" : "hn,github");
  return [...new Set(configured.split(",").map((item) => item.trim()))].map((name) => {
    if (!Object.hasOwn(available, name))
      throw new Error("Choose RESEARCH_SOURCES from hn,github,searxng. SearXNG requires SEARXNG_URL.");
    return available[name];
  });
}

// Raise recent, explicit requests above incidental keyword mentions. Never auto-qualify.
function intent(item: Evidence): number {
  const text = item.title + " " + item.text;
  const request =
    /\b(?:looking for|seeking|we need|who can|any recommendations|can anyone|request for proposal|RFP|help wanted)\b/i;
  const friction =
    /\b(?:manual(?:ly)?|workaround|re-?key(?:ing)?|takes? hours|still using|time[- ]consuming)\b/i;
  const money = /\b(?:budget|pay for|willing to pay|quote|contractor|paid pilot)\b/i;
  return 3 * Number(request.test(text)) + 2 * Number(money.test(text)) + Number(friction.test(text));
}

async function collect(feed: Feed): Promise<Evidence[]> {
  const response = await fetch(feed.url, {
    headers: { Accept: "application/json", "User-Agent": "company-agents-research" },
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("HTTP " + response.status);
  }
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error("Response exceeds 2 MiB");
    }
    chunks.push(value);
  }

  const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const list = row(data) ? data[feed.key] : undefined;
  if (!Array.isArray(list)) throw new Error("Unexpected JSON response");
  const results: Evidence[] = [];
  for (const entry of list.slice(0, 100)) {
    if (!row(entry)) continue;
    const item = feed.map(entry);
    if (!item) continue;
    // No automatic contact enrichment. Search results can never set a recipient.
    try {
      results.push(record({ ...item, source: feed.name }));
    } catch {
      /* Drop snippets with missing or malformed fields. */
    }
  }
  if (list.length && !results.length) throw new Error("No usable records");
  return results;
}

/** Treat collected snippets as untrusted leads for human review. No result URL is fetched. */
export async function research(query: string, options: Options = {}): Promise<Evidence[]> {
  const { limit = 12, purpose = "pain", file } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new Error("Research limit must be 1–50");
  if (file !== undefined) return unique(await imported(file), limit);
  const terms = query.trim().replace(/\s+/g, " ");
  if (!terms || terms.length > 240) throw new Error("Use 1–240 characters of public search keywords");

  const sources = feeds(terms, purpose, limit);
  const batches = await Promise.allSettled(sources.map(collect));
  const available: Evidence[][] = [];
  const failures: string[] = [];
  batches.forEach((batch, i) => {
    if (batch.status === "fulfilled") {
      if (purpose === "prospects") batch.value.sort((a, b) => intent(b) - intent(a));
      available.push(batch.value);
    } else {
      const message = batch.reason?.message;
      const status = /^HTTP \d+$/.test(message) ? message : "source unavailable";
      failures.push(`${sources[i].name} (${status})`);
    }
  });
  if (failures.length) {
    const message = `Research incomplete: ${failures.join(", ")}. Check settings or use an evidence file.`;
    if (!available.length) throw new Error(message);
    console.warn(message);
  }
  // Interleave by rank so a single high-volume provider cannot hide all other evidence.
  const rows: Evidence[] = [];
  for (let i = 0; i < Math.max(...available.map((list) => list.length)); i++)
    for (const list of available) if (list[i]) rows.push(list[i]);
  return unique(rows, limit);
}

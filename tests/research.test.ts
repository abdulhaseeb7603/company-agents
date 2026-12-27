import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { research } from "../src/business/research.js";

const imported = {
  title: "Request for purchasing help",
  text: "We retype order lines manually.",
  url: "https://example.org/order",
  source: "Public request",
  date: "2025-04-16",
  company: "Example Inc.",
  email: "office@example.org",
};
const fetchMock = vi.fn<typeof fetch>();
let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "company-agents-research-"));
  file = join(dir, "input.json");
  vi.stubEnv("RESEARCH_SOURCES", "hn,github");
  vi.stubEnv("SEARXNG_URL", "");
  vi.stubGlobal("fetch", fetchMock.mockReset());
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { force: true, recursive: true });
});

describe("owner-supplied research", () => {
  it("imports explicitly supplied contacts without searching, deduplicating tracking links", async () => {
    const other = { ...imported, url: "https://example.org/order?id=2" };
    await writeFile(
      file,
      JSON.stringify([
        imported,
        { ...imported, url: "https://example.org/order/?utm_source=x#section" },
        other,
      ]),
    );
    expect(await research("", { file })).toEqual([imported, other]);
    expect(await research("", { file, limit: 1 })).toEqual([imported]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([
    { url: "javascript:alert(1)" },
    { url: "https://me:secret@example.org" },
    { date: "2025-02-30" },
    { email: "person@example.com\r\nBcc:other@example.com" },
    { company: 4 },
    { title: "<br>" },
    { text: "" },
  ])("rejects invalid input in row 2", async (bad) => {
    await writeFile(file, JSON.stringify([imported, { ...imported, ...bad }]));
    await expect(research("test", { file })).rejects.toThrow("Evidence row 2");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects files that are too large for the importer", async () => {
    await writeFile(file, " ".repeat(2 * 1024 * 1024 + 1));
    await expect(research("test", { file })).rejects.toThrow("2 MiB");
  });
  it("rejects malformed JSON without disclosing the contents", async () => {
    await writeFile(file, "malformed secret data");
    await expect(research("test", { file })).rejects.toThrow(
      /^Cannot read valid JSON from the evidence file$/,
    );
  });
});

describe("search providers", () => {
  it("interleaves sources, links to comments, decodes snippets and skips unknown dates", async () => {
    const hits = [
      {
        objectID: "12",
        story_title: "Ask HN: Orders?",
        comment_text: "A<p>B &amp; C",
        created_at: "2024-01-01T12:00:00Z",
      },
      { objectID: "13", title: "Another", created_at: "2025-02-31" },
    ];
    const issue = {
      title: "Manual entry",
      body: "Support needed",
      html_url: "https://github.com/org/repo/issues/1",
    };
    fetchMock
      .mockResolvedValueOnce(Response.json({ hits }))
      .mockResolvedValueOnce(Response.json({ items: [issue] }));
    const records = await research("manual orders");
    expect(records[0]).toEqual({
      title: "Ask HN: Orders?",
      url: "https://news.ycombinator.com/item?id=12",
      text: "A B & C",
      date: hits[0].created_at,
      source: "Hacker News",
    });
    expect(records[1].url).toBe(issue.html_url);
    expect(records[1].date).toBeUndefined();
    expect(records[2].date).toBeUndefined();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "error" });
    expect((fetchMock.mock.calls[1][0] as URL).searchParams.get("q")).toContain("is:issue is:open");
  });
  it("finds open source alternatives and Show HN entries in competitor mode", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ hits: [] })).mockResolvedValueOnce(
      Response.json({
        items: [
          {
            full_name: "org/parser",
            description: "Existing tool",
            html_url: "https://github.com/org/parser",
          },
        ],
      }),
    );
    const records = await research("invoices", { purpose: "competitors" });
    expect(records[0].title).toBe("org/parser");
    expect((fetchMock.mock.calls[0][0] as URL).searchParams.get("tags")).toBe("show_hn");
    expect((fetchMock.mock.calls[1][0] as URL).pathname).toBe("/search/repositories");
  });
  it("orders prospect queries by recency and never copies contact fields from search data", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ hits: [{ ...imported, objectID: "42" }] }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    const records = await research("invoices", { purpose: "prospects" });
    expect(records[0]).not.toHaveProperty("email");
    expect(records[0]).not.toHaveProperty("company");
    expect((fetchMock.mock.calls[0][0] as URL).pathname).toBe("/api/v1/search_by_date");
    expect((fetchMock.mock.calls[1][0] as URL).searchParams.get("sort")).toBe("created");
  });
  it("ranks an explicit buyer request ahead of incidental mentions", async () => {
    vi.stubEnv("RESEARCH_SOURCES", "hn");
    fetchMock.mockResolvedValueOnce(
      Response.json({
        hits: [
          { objectID: "1", title: "Our story about invoices" },
          { objectID: "2", title: "Looking for an invoice tool", story_text: "We have a budget." },
        ],
      }),
    );
    const records = await research("invoice", { purpose: "prospects", limit: 1 });
    expect(records).toHaveLength(1);
    expect(records[0].url).toContain("id=2");
  });
  it("can use SearXNG only, treats result URLs as data, and fails closed on bad source selection", async () => {
    vi.stubEnv("SEARXNG_URL", "http://127.0.0.1:8888/");
    vi.stubEnv("RESEARCH_SOURCES", "searxng");
    fetchMock.mockResolvedValueOnce(
      Response.json({
        results: [
          { url: "file:///etc/passwd", content: "Invalid", title: "Invalid" },
          { ...imported, content: imported.text, publishedDate: imported.date },
        ],
      }),
    );
    const records = await research("orders & export", { purpose: "prospects" });
    expect(records).toEqual([
      {
        url: imported.url,
        title: imported.title,
        text: imported.text,
        date: imported.date,
        source: "SearXNG",
      },
    ]);
    const url = fetchMock.mock.calls[0][0] as URL;
    expect(url.origin + url.pathname).toBe("http://127.0.0.1:8888/search");
    expect(url.searchParams.get("format")).toBe("json");
    expect(url.searchParams.get("q")).toContain("orders & export");
    vi.stubEnv("RESEARCH_SOURCES", "unknown");
    await expect(research("x")).rejects.toThrow("RESEARCH_SOURCES");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("preserves good providers on partial failure, warns without publishing secrets", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock
      .mockRejectedValueOnce(new Error("secret query here"))
      .mockResolvedValueOnce(
        Response.json({ items: [{ title: "Title", html_url: "https://example.org/a" }] }),
      );
    expect(await research("hello")).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Hacker News"));
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("secret"));
  });
  it("distinguishes no findings from an unavailable provider, without retry loops", async () => {
    vi.stubEnv("RESEARCH_SOURCES", "github");
    fetchMock
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(" ".repeat(2 * 1024 * 1024 + 1)));
    expect(await research("test")).toEqual([]);
    await expect(research("test")).rejects.toThrow("HTTP 429");
    await expect(research("test")).rejects.toThrow("source unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("rejects unreasonable request sizes before any network activity", async () => {
    for (const limit of [NaN, 0, 1.5, 51])
      await expect(research("x", { limit })).rejects.toThrow("limit");
    await expect(research(" ")).rejects.toThrow("keywords");
    await expect(research("x".repeat(241))).rejects.toThrow("keywords");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

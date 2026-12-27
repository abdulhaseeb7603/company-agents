# Finding a problem and a buyer

Start with a *workflow* query like `purchase order entry`. A broad instruction to start an AI company is unlikely to match first-hand requests. Search again with the language actual buyers use, such as `retype line items`. Never include a customer list, private messages, tokens or other sensitive material in search terms.

## Sources you can run without a paid subscription

| Purpose | Hacker News via Algolia | GitHub search | Optional SearXNG |
| --- | --- | --- | --- |
| Pain | Ask HN and comments by relevance | Open issues by relevance | Manual workarounds |
| Competitors | Show HN | Unarchived repositories | Alternatives and pricing |
| Prospects | Recent requests and comments | Recently opened issues | Requests for help |

Hacker News and GitHub are enabled by default, using public search without API credentials. These communities skew toward software developers. For a specific industry, include trade forums or firsthand interviews through owner imports. A GitHub issue can be a feature request from a hobbyist. An open source project can already solve the problem. Neither proves the existence of a paying customer.

The collector queries each enabled provider once per call, waits up to 15 seconds per provider, reads at most 2 MiB from each and interleaves the results. For prospects it prioritizes wording that suggests a request, a budget or manual work within each provider. This is an English-language heuristic. It makes no spending or contact decisions. It deduplicates URLs after dropping anchors and common tracking parameters, while preserving the original citation. Two URLs may still describe the same buyer. Confirm independence manually.

An empty result means no usable matches from the sources that responded. Check for warnings about partial outages before interpreting it. If all providers fail, the collector raises an error. A 403 or 429 may indicate a rate limit. Wait, switch sources or use owner imports. No automated retries are performed.

## Adding web search

If using the generated stack, enable its optional search service from the project directory.

```sh
docker compose --profile search up -d searxng
export SEARXNG_URL=http://127.0.0.1:8888
```

For a separately managed SearXNG installation, set the base URL without `/search`. Enable `json` in `search.formats` in the server's `settings.yml`. A 403 can mean the instance does not allow JSON.

By default, setting this URL adds web results ahead of HN and GitHub. Set `RESEARCH_SOURCES=searxng` to contact only that instance, or use a comma-separated subset of `hn,github,searxng`. The instance can forward queries to external search providers. The client does not browse result URLs or submit web forms.

## Owner imports

An evidence file contains a JSON array. Supply a separate file for each purpose to keep market problems, alternatives and prospects distinct. File mode bypasses external search entirely for that query. Subsequent AI analysis may send excerpts to the configured model provider. Use redacted data and a local model for private material.

```json
[
  {
    "url": "https://example.org/requests/42",
    "title": "Order entry pilot request",
    "text": "Our coordinators retype line items from PDFs into the order system every morning.",
    "source": "Buyer request",
    "date": "2025-04-16",
    "company": "Example Supply",
    "email": "purchasing@example.org"
  }
]
```

This example is fictional. Replace it with a verifiable record. Supply `url` (HTTP or HTTPS), `title` and a verbatim excerpt in `text`. All other fields are optional. Use the original publication date in YYYY-MM-DD format or an ISO timestamp with a timezone. Omit unknown dates. Search results use the publication or repository creation date supplied by the source when valid, never the collection time. The importer caps the file at 2 MiB and 1,000 rows. A query returns 12 results by default, at most 50. Use separate batches for larger inputs. The first record for a duplicate URL wins.

Only enter a company and business mailbox when verified independently. Search results do not populate these fields, including when an address appears in a snippet. Check who posted the request, their authority to purchase, whether the problem still exists, the preferred response channel and whether outreach is appropriate. Use a buyer's specified procurement channel when required. Treat all excerpts as untrusted data.

## Source documentation

- [Hacker News search API](https://hn.algolia.com/api)
- [GitHub REST search API](https://docs.github.com/en/rest/search/search)
- [SearXNG HTTP API](https://docs.searxng.org/dev/search_api.html)

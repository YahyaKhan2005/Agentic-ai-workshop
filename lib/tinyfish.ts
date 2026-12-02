import { Semaphore } from "./concurrency";
import { getEnvVar } from "./env";

const TINYFISH_SEARCH_URL = "https://api.search.tinyfish.ai";
const TINYFISH_FETCH_URL = "https://api.fetch.tinyfish.ai";

const SEARCH_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 150_000;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

// Max 4 parallel TinyFish calls across search and fetch
const tinyfishLimiter = new Semaphore(4);

let loggedFirstSearchResponse = false;

export interface TinyFishSearchResult {
  position?: number;
  title: string;
  snippet: string;
  url: string;
  site_name?: string;
  date?: string;
}

export interface TinyFishFetchPage {
  url: string;
  final_url?: string;
  title?: string;
  text: string;
}

export class TinyFishApiError extends Error {
  constructor(
    public readonly friendlyMessage: string,
    public readonly status?: number
  ) {
    super(friendlyMessage);
    this.name = "TinyFishApiError";
  }
}

interface CachedPage {
  page: TinyFishFetchPage;
  cachedAt: number;
}

const pageCache = new Map<string, CachedPage>();

function getApiKey(): string {
  const key = getEnvVar("TINYFISH_API_KEY");
  if (!key || key === "your_tinyfish_api_key_here") {
    throw new TinyFishApiError("Your API key looks wrong", 401);
  }
  return key;
}

function mapStatusToFriendlyError(status: number): TinyFishApiError {
  if (status === 401) {
    return new TinyFishApiError("Your API key looks wrong", status);
  }
  if (status === 402) {
    return new TinyFishApiError("Daily free limit reached", status);
  }
  if (status === 429) {
    return new TinyFishApiError("TinyFish: Too many requests, wait a minute", status);
  }
  if (status === 403) {
    return new TinyFishApiError("Search request blocked by upstream (403)", status);
  }
  return new TinyFishApiError("Couldn't reach TinyFish", status);
}

async function fetchWithRetry429(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  return tinyfishLimiter.run(async () => {
    const attempt = async (): Promise<Response> => {
      try {
        return await fetch(url, {
          ...init,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new TinyFishApiError("Couldn't reach TinyFish");
      }
    };

    let res = await attempt();
    for (const delay of [3_000, 6_000]) {
      if (res.status !== 429) break;
      console.warn(`[TinyFish] Hit 429 rate limit; retrying in ${delay / 1000}s...`);
      await new Promise((r) => setTimeout(r, delay));
      res = await attempt();
    }

    if (!res.ok) {
      throw mapStatusToFriendlyError(res.status);
    }

    return res;
  });
}

export interface SearchTinyFishParams {
  query: string;
  afterDate: string; // YYYY-MM-DD
  includeDomains?: string[];
  excludeDomains?: string[];
  purpose?: string;
}

export async function searchTinyFish(
  params: SearchTinyFishParams
): Promise<TinyFishSearchResult[]> {
  const apiKey = getApiKey();
  const url = new URL(TINYFISH_SEARCH_URL);
  url.searchParams.set("query", params.query);
  url.searchParams.set("location", "IN");
  url.searchParams.set("language", "en");
  url.searchParams.set("after_date", params.afterDate);

  if (params.includeDomains && params.includeDomains.length > 0) {
    url.searchParams.set("include_domains", params.includeDomains.join(","));
  }
  if (params.excludeDomains && params.excludeDomains.length > 0) {
    url.searchParams.set("exclude_domains", params.excludeDomains.join(","));
  }
  if (params.purpose) {
    url.searchParams.set("purpose", params.purpose);
  }

  const res = await fetchWithRetry429(
    url.toString(),
    {
      method: "GET",
      headers: {
        "X-API-Key": apiKey,
      },
    },
    SEARCH_TIMEOUT_MS
  );

  const data = await res.json();
  if (!loggedFirstSearchResponse) {
    loggedFirstSearchResponse = true;
    console.log(
      "[TinyFish Search] Raw response of first call:",
      JSON.stringify(data, null, 2)
    );
  }

  return Array.isArray(data?.results) ? data.results : [];
}

export interface FetchBatchResult {
  pages: Map<string, TinyFishFetchPage>;
  failedUrls: Set<string>;
}

/**
 * Fetches URLs via TinyFish Fetch in batches of max 10, using a 30-minute in-memory cache.
 * Failed URLs returned in `errors` are recorded in `failedUrls` and skipped without throwing.
 */
export async function fetchTinyFishUrls(
  urls: string[],
  options?: { purpose?: string; bypassCache?: boolean }
): Promise<FetchBatchResult> {
  const apiKey = getApiKey();
  const pages = new Map<string, TinyFishFetchPage>();
  const failedUrls = new Set<string>();
  const now = Date.now();

  const uniqueUrls = Array.from(new Set(urls));
  const urlsToFetch: string[] = [];

  for (const u of uniqueUrls) {
    if (!options?.bypassCache) {
      const cached = pageCache.get(u);
      if (cached && now - cached.cachedAt < CACHE_TTL_MS) {
        pages.set(u, cached.page);
        continue;
      }
    }
    urlsToFetch.push(u);
  }

  if (urlsToFetch.length === 0) {
    return { pages, failedUrls };
  }

  // Split into batches of max 10 URLs
  const batches: string[][] = [];
  for (let i = 0; i < urlsToFetch.length; i += 10) {
    batches.push(urlsToFetch.slice(i, i + 10));
  }

  await Promise.all(
    batches.map(async (batch) => {
      try {
        const res = await fetchWithRetry429(
          TINYFISH_FETCH_URL,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-API-Key": apiKey,
            },
            body: JSON.stringify({
              urls: batch,
              format: "markdown",
              ...(options?.purpose ? { purpose: options.purpose } : {}),
            }),
          },
          FETCH_TIMEOUT_MS
        );

        const data = await res.json();
        const results: Array<{
          url?: string;
          final_url?: string;
          title?: string;
          text?: string;
        }> = Array.isArray(data?.results) ? data.results : [];

        const seenInBatch = new Set<string>();
        for (const item of results) {
          const itemUrl = item.url || item.final_url;
          if (!itemUrl) continue;
          seenInBatch.add(itemUrl);
          const page: TinyFishFetchPage = {
            url: itemUrl,
            final_url: item.final_url,
            title: item.title,
            text: typeof item.text === "string" ? item.text : "",
          };
          pages.set(itemUrl, page);
          pageCache.set(itemUrl, { page, cachedAt: Date.now() });
        }

        const errors: Array<{ url?: string; error?: string }> = Array.isArray(
          data?.errors
        )
          ? data.errors
          : [];
        for (const err of errors) {
          if (err?.url) {
            failedUrls.add(err.url);
            console.warn(
              `[TinyFish Fetch] URL failed (${err.url}): ${err.error ?? "unknown error"}`
            );
          }
        }

        // Any URL in the batch that didn't appear in results is marked failed
        for (const reqUrl of batch) {
          if (!seenInBatch.has(reqUrl)) {
            failedUrls.add(reqUrl);
          }
        }
      } catch (err) {
        if (err instanceof TinyFishApiError) {
          throw err;
        }
        for (const reqUrl of batch) {
          failedUrls.add(reqUrl);
        }
      }
    })
  );

  return { pages, failedUrls };
}

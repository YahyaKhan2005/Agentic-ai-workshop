import {
  ALL_CATEGORIES,
  EXCLUDED_SOCIAL_DOMAINS,
  TRUSTED_SOURCES,
  type OpportunityCategory,
  type SourceConfig,
} from "@/config/sources";
import { mapWithConcurrency } from "./concurrency";
import { buildFallbackOpportunities } from "./fallback-extractor";
import {
  extractOpportunitiesWithGemini,
  GeminiApiError,
  triageSearchResultsWithGemini,
  understandUserWithGemini,
} from "./gemini";
import {
  fetchTinyFishUrls,
  searchTinyFish,
  TinyFishApiError,
  type TinyFishSearchResult,
} from "./tinyfish";
import type {
  Opportunity,
  RadarRequestInput,
  RadarSSEEvent,
  SourceHealthStatus,
  SourceStatusEntry,
} from "./types";

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function getDaysAgoIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

function slugifyKeyword(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function dedupeSearchResults(
  results: TinyFishSearchResult[],
  maxPerDomain = 3
): TinyFishSearchResult[] {
  const seenUrls = new Set<string>();
  const domainCounts = new Map<string, number>();
  const out: TinyFishSearchResult[] = [];

  for (const r of results) {
    if (!r.url || seenUrls.has(r.url)) continue;
    const domain = extractDomain(r.url);
    const count = domainCounts.get(domain) ?? 0;
    if (domain && count >= maxPerDomain) continue;
    seenUrls.add(r.url);
    if (domain) domainCounts.set(domain, count + 1);
    out.push(r);
  }
  return out;
}

function normalizeKey(title: string, org: string): string {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  return `${norm(title)}::${norm(org)}`;
}

function infoRichnessScore(opp: Opportunity): number {
  let score = 0;
  if (opp.deadline_iso) score += 4;
  if (opp.stipend_or_prize) score += 2;
  if (opp.evidence) score += opp.evidence.length / 50;
  if (opp.eligibility && opp.eligibility !== "Check official link") score += 2;
  score += opp.keyword_matches.length;
  return score;
}

function resolveSourceForUrl(
  url: string,
  sources: SourceConfig[]
): SourceConfig | undefined {
  const domain = extractDomain(url);
  return sources.find(
    (s) =>
      url.startsWith(s.url) ||
      domain === s.domain.replace(/^www\./, "").toLowerCase() ||
      domain.endsWith(`.${s.domain.replace(/^www\./, "").toLowerCase()}`)
  );
}

export async function runRadarPipeline(
  input: RadarRequestInput,
  emit: (event: RadarSSEEvent) => void
): Promise<void> {
  const todayIso = getTodayIso();
  const afterDate = getDaysAgoIso(60);

  try {
    // STEP 1 - UNDERSTAND (Gemini)
    emit({
      type: "step",
      step: "understanding",
      message: "Understanding your profile and goals...",
    });

    const requestedCategories =
      input.categories && input.categories.length > 0
        ? input.categories
        : [];

    let understood;
    try {
      understood = await understandUserWithGemini(
        input.lookingFor,
        input.profile,
        requestedCategories,
        todayIso
      );
    } catch (err) {
      if (err instanceof GeminiApiError && (err.status === 401 || err.status === 402)) {
        throw err;
      }
      console.warn("[Step 1 - Understand] LLM unavailable/rate-limited, using keyword fallback:", err);
      const fallbackKeywords = Array.from(
        new Set(
          `${input.lookingFor} ${input.profile}`
            .toLowerCase()
            .split(/[^a-z0-9+#.]+/)
            .filter((w) => w.length >= 3)
        )
      ).slice(0, 7);
      understood = {
        categories:
          requestedCategories.length > 0 ? requestedCategories : ALL_CATEGORIES,
        keywords: fallbackKeywords.length > 0 ? fallbackKeywords : [input.lookingFor],
        skills: fallbackKeywords,
        level: "undergraduate",
        location_preference: "any",
        search_queries: [
          `${input.lookingFor} India apply`,
          `${input.lookingFor} registration open`,
          `${input.lookingFor} 2026 2027`,
        ],
      };
    }

    console.log("[Step 1 - Understand] Keywords:", understood.keywords);
    console.log("[Step 1 - Understand] Search queries:", understood.search_queries);
    emit({ type: "understood", data: understood });

    const activeCategories: OpportunityCategory[] =
      requestedCategories.length > 0
        ? requestedCategories
        : understood.categories.length > 0
          ? understood.categories
          : ALL_CATEGORIES;

    const selectedSources = TRUSTED_SOURCES.filter((s) =>
      activeCategories.includes(s.category)
    );
    const trustedDomains = Array.from(new Set(selectedSources.map((s) => s.domain)));

    // STEP 2 - GATHER (A and B in parallel)
    emit({
      type: "step",
      step: "searching",
      message: `Searching ${selectedSources.length} trusted sites and the web...`,
    });

    const queries = understood.search_queries.slice(0, 5);
    const bestQuery = queries[0] || input.lookingFor;

    const searchPromise = (async () => {
      const trustedSearchPromises = queries.map((query) =>
        searchTinyFish({
          query,
          afterDate,
          includeDomains: trustedDomains,
          purpose: `Find currently open student opportunities in India matching: ${input.lookingFor}`,
        }).catch((err) => {
          if (err instanceof TinyFishApiError && (err.status === 401 || err.status === 402)) {
            throw err;
          }
          console.warn(`[Step 2A] Search failed for "${query}":`, err);
          return [] as TinyFishSearchResult[];
        })
      );

      const openWebPromise = searchTinyFish({
        query: `${bestQuery} India apply`,
        afterDate,
        excludeDomains: EXCLUDED_SOCIAL_DOMAINS,
        purpose: `Find open student opportunities in India matching: ${bestQuery}`,
      }).catch((err) => {
        if (err instanceof TinyFishApiError && (err.status === 401 || err.status === 402)) {
          throw err;
        }
        console.warn("[Step 2A] Open-web search failed:", err);
        return [] as TinyFishSearchResult[];
      });

      const allBatches = await Promise.all([...trustedSearchPromises, openWebPromise]);
      const merged = dedupeSearchResults(allBatches.flat(), 3);
      console.log(`[Step 2A] Total deduped search results found: ${merged.length}`);
      return merged;
    })();

    // B) Source listing pages + Internshala keyword URLs
    const listingUrls = selectedSources.map((s) => s.url);
    const internshalaKeywordUrls: string[] = [];
    if (activeCategories.includes("Internships")) {
      for (const kw of understood.keywords.slice(0, 2)) {
        const slug = slugifyKeyword(kw);
        if (slug) {
          internshalaKeywordUrls.push(
            `https://internshala.com/internships/${slug}-internship/`
          );
        }
      }
    }

    const searchResults = await searchPromise;

    // STEP 3 - TRIAGE SEARCH RESULTS (Gemini / OpenRouter)
    let triaged: Array<{ url: string; reason: string }> = [];
    try {
      triaged = await triageSearchResultsWithGemini(
        searchResults,
        understood.keywords,
        todayIso
      );
      console.log(
        "[Step 3 - Triage] Selected URLs and reasons:",
        JSON.stringify(triaged, null, 2)
      );
    } catch (err) {
      if (err instanceof GeminiApiError && (err.status === 401 || err.status === 402)) {
        throw err;
      }
      console.warn("[Step 3 - Triage] Triage failed/timed out, falling back to top 8 search URLs:", err);
      triaged = searchResults.slice(0, 8).map((r) => ({
        url: r.url,
        reason: "Fallback: top search result",
      }));
    }

    const triagedUrls = triaged.map((t) => t.url);
    const allUrlsToFetch = Array.from(
      new Set([...listingUrls, ...internshalaKeywordUrls, ...triagedUrls])
    );

    // STEP 4 - FETCH
    emit({
      type: "step",
      step: "reading",
      message: `Reading ${allUrlsToFetch.length} pages via TinyFish...`,
    });

    emit({
      type: "reading",
      urls: allUrlsToFetch.map((u) => {
        const src = resolveSourceForUrl(u, TRUSTED_SOURCES);
        return {
          url: u,
          label: src ? src.name : extractDomain(u) || u,
          status: "loading",
        };
      }),
    });

    const { pages, failedUrls } = await fetchTinyFishUrls(allUrlsToFetch, {
      purpose: "Extract currently open internships, hackathons, competitions, scholarships, fellowships, and open-source programs",
    });

    // Log chars per page & emit updated reading pills
    const readingUpdate = allUrlsToFetch.map((u) => {
      const page = pages.get(u);
      const src = resolveSourceForUrl(u, TRUSTED_SOURCES);
      const label = src ? src.name : extractDomain(u) || u;
      let status: "ok" | "thin" | "failed" = "failed";
      if (page && !failedUrls.has(u)) {
        status = page.text.length >= 500 ? "ok" : "thin";
      }
      console.log(
        `[Step 4 - Fetch] ${label} (${u}): status=${status}, chars=${page?.text.length ?? 0}`
      );
      return { url: u, label, status };
    });
    emit({ type: "reading", urls: readingUpdate });

    // Build source status map
    const sourceStatusMap = new Map<string, SourceStatusEntry>();
    for (const s of TRUSTED_SOURCES) {
      const isSelected = selectedSources.some((sel) => sel.url === s.url);
      if (!isSelected) {
        sourceStatusMap.set(s.name, {
          ...s,
          status: "unused",
          chars: 0,
          opportunitiesFound: 0,
        });
        continue;
      }
      const page = pages.get(s.url);
      let status: SourceHealthStatus = "failed";
      const chars = page?.text.length ?? 0;
      if (page && !failedUrls.has(s.url)) {
        status = chars >= 500 ? "ok" : "thin";
      }
      sourceStatusMap.set(s.name, {
        ...s,
        status,
        chars,
        opportunitiesFound: 0,
      });
    }

    // Filter pages worth extracting
    const internshalaKeywordSet = new Set(internshalaKeywordUrls);
    const pagesToExtract = Array.from(pages.entries())
      .filter(([url, page]) => {
        if (failedUrls.has(url)) return false;
        // Ignore Internshala keyword URLs if they returned thin text
        if (internshalaKeywordSet.has(url) && page.text.length < 500) {
          return false;
        }
        return page.text.trim().length >= 200;
      })
      .map(([url, page]) => {
        const src = resolveSourceForUrl(url, TRUSTED_SOURCES);
        return {
          url,
          text: page.text,
          sourceName: src ? src.name : extractDomain(url) || "Web",
        };
      })
      .slice(0, 8);

    // STEP 5 - EXTRACT AND MATCH (Gemini, max 4 in parallel)
    emit({
      type: "step",
      step: "matching",
      message: `Extracting and matching opportunities from ${pagesToExtract.length} pages...`,
    });

    let lastLlmError: GeminiApiError | null = null;
    const extractedPerPage = await mapWithConcurrency(
      pagesToExtract,
      4,
      async (item) => {
        try {
          const opps = await extractOpportunitiesWithGemini(
            item.text,
            item.url,
            item.sourceName,
            todayIso,
            understood.keywords,
            input.profile
          );
          console.log(
            `[Step 5 - Extract] ${item.sourceName} (${item.url}): extracted ${opps.length} items`
          );
          return opps;
        } catch (err) {
          if (err instanceof GeminiApiError) {
            lastLlmError = err;
            if (err.status === 401 || err.status === 402) {
              throw err;
            }
          }
          console.warn(`[Step 5 - Extract] Skipping ${item.url} due to error:`, err);
          return [] as Opportunity[];
        }
      }
    );

    const allExtracted = extractedPerPage.flat();
    const llmErr = lastLlmError as GeminiApiError | null;
    if (allExtracted.length === 0 && llmErr) {
      if (llmErr.status === 401 || llmErr.status === 402) {
        throw llmErr;
      }
      console.warn(
        "[Step 5 - Fallback] LLM rate-limited across all pages; building opportunities from live TinyFish data..."
      );
      allExtracted.push(
        ...buildFallbackOpportunities(
          searchResults,
          pagesToExtract.map((p) => ({
            ...p,
            title: pages.get(p.url)?.title,
          })),
          understood.keywords
        )
      );
    }

    // STEP 6 - VALIDATE AND RANK (in code, not AI)
    const activeOpportunities: Opportunity[] = [];
    let droppedExpiredCount = 0;

    for (const opp of allExtracted) {
      if (opp.deadline_iso && opp.deadline_iso < todayIso) {
        droppedExpiredCount++;
        continue;
      }
      activeOpportunities.push(opp);
    }

    console.log(
      `[Step 6 - Validate] Extracted=${allExtracted.length}, DroppedExpired=${droppedExpiredCount}, Remaining=${activeOpportunities.length}`
    );

    // Dedupe by normalized title + organization (keep the one with more info)
    const dedupedMap = new Map<string, Opportunity>();
    for (const opp of activeOpportunities) {
      const key = normalizeKey(opp.title, opp.organization);
      const existing = dedupedMap.get(key);
      if (!existing || infoRichnessScore(opp) > infoRichnessScore(existing)) {
        dedupedMap.set(key, opp);
      }
    }

    // Sort by fit_score desc, then nearest deadline_iso (nulls last)
    const ranked = Array.from(dedupedMap.values())
      .sort((a, b) => {
        if (b.fit_score !== a.fit_score) {
          return b.fit_score - a.fit_score;
        }
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso) return -1;
        if (b.deadline_iso) return 1;
        return 0;
      })
      .slice(0, 30);

    // Count opportunities found per source
    for (const opp of ranked) {
      const entry = sourceStatusMap.get(opp.source_name);
      if (entry) {
        entry.opportunitiesFound += 1;
      }
    }

    emit({ type: "sources", sources: Array.from(sourceStatusMap.values()) });
    emit({
      type: "result",
      opportunities: ranked,
      droppedExpiredCount,
    });
    emit({ type: "step", step: "done", message: "Done" });
    emit({ type: "done" });
  } catch (err) {
    let friendly = "Something went wrong while scanning opportunities.";
    if (err instanceof TinyFishApiError || err instanceof GeminiApiError) {
      friendly = err.friendlyMessage;
    } else if (err instanceof Error) {
      console.error("[RadarPipeline] Unexpected error:", err);
    }
    emit({ type: "error", message: friendly });
    emit({ type: "done" });
  }
}

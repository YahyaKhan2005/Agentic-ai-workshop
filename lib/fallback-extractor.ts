import {
  CATEGORY_TO_TYPE,
  TRUSTED_SOURCES,
  type OpportunityType,
} from "@/config/sources";
import type { TinyFishSearchResult } from "./tinyfish";
import type { Opportunity } from "./types";

function inferType(url: string, text: string): OpportunityType {
  const lower = `${url} ${text}`.toLowerCase();
  if (lower.includes("hackathon") || lower.includes("buildathon")) return "Hackathon";
  if (lower.includes("scholarship") || lower.includes("daad") || lower.includes("buddy4study")) {
    return "Scholarship";
  }
  if (lower.includes("fellowship") || lower.includes("fellow")) return "Fellowship";
  if (
    lower.includes("gsoc") ||
    lower.includes("gssoc") ||
    lower.includes("outreachy") ||
    lower.includes("open source") ||
    lower.includes("open-source")
  ) {
    return "Open Source";
  }
  if (lower.includes("competition") || lower.includes("contest") || lower.includes("kaggle")) {
    return "Competition";
  }

  for (const src of TRUSTED_SOURCES) {
    if (url.includes(src.domain)) {
      return CATEGORY_TO_TYPE[src.category];
    }
  }
  return "Internship";
}

function inferMode(text: string): Opportunity["mode"] {
  const lower = text.toLowerCase();
  if (lower.includes("remote") || lower.includes("work from home")) return "Remote";
  if (lower.includes("hybrid")) return "Hybrid";
  if (lower.includes("online") || lower.includes("virtual")) return "Online";
  if (lower.includes("in-person") || lower.includes("onsite") || lower.includes("on-site")) {
    return "In-person";
  }
  return "Online";
}

function extractStipendOrPrize(text: string): string | null {
  const match = text.match(
    /(?:₹|Rs\.?|INR|\$)\s?[\d,]+(?:\s?[-–to]+\s?(?:₹|Rs\.?|INR|\$)?\s?[\d,]+)?(?:\s*\/\s*(?:month|mo|yr|year))?/i
  );
  return match ? match[0].trim() : null;
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "Web";
  }
}

/**
 * Deterministic fallback used when OpenRouter/Gemini hit 429/503.
 * Builds real Opportunity cards strictly from live TinyFish Search & Fetch data.
 */
export function buildFallbackOpportunities(
  searchResults: TinyFishSearchResult[],
  fetchedPages: Array<{ url: string; text: string; sourceName: string; title?: string }>,
  keywords: string[]
): Opportunity[] {
  const lowerKeywords = keywords.map((k) => k.toLowerCase()).filter(Boolean);
  const out: Opportunity[] = [];
  const seenUrls = new Set<string>();

  const scoreMatches = (haystack: string): string[] => {
    const lower = haystack.toLowerCase();
    return keywords.filter((_, i) => lower.includes(lowerKeywords[i]));
  };

  // 1. Prefer specific search results (usually individual opportunity pages)
  for (const r of searchResults) {
    if (!r.url || seenUrls.has(r.url)) continue;
    const title = (r.title || "").trim();
    if (!title) continue;
    // Skip obvious listicles/blogs
    if (/\b(top\s+\d+|best\s+\d+|how\s+to|roadmap|tips)\b/i.test(title)) continue;

    seenUrls.add(r.url);
    const combined = `${title} ${r.snippet || ""}`;
    const matched = scoreMatches(combined);
    const src = TRUSTED_SOURCES.find((s) => r.url.includes(s.domain));
    const sourceName = src?.name || r.site_name || domainOf(r.url);

    out.push({
      title: title.slice(0, 120),
      organization: sourceName,
      type: inferType(r.url, combined),
      mode: inferMode(combined),
      location: inferMode(combined) === "Remote" ? "Remote / India" : "India / Online",
      deadline_text: "Not listed",
      deadline_iso: null,
      eligibility: "Check official link for full eligibility",
      stipend_or_prize: extractStipendOrPrize(combined),
      link: r.url,
      evidence: (r.snippet || "").slice(0, 180),
      keyword_matches: matched,
      fit_score: Math.min(10, Math.max(4, 5 + matched.length)),
      why_it_fits:
        matched.length > 0
          ? `Matches your keywords: ${matched.slice(0, 4).join(", ")}.`
          : `Live listing found on ${sourceName} for your search.`,
      source_name: sourceName,
    });
  }

  // 2. Also include fetched trusted pages if we still have few results
  for (const p of fetchedPages) {
    if (out.length >= 15) break;
    if (!p.url || seenUrls.has(p.url)) continue;
    seenUrls.add(p.url);

    const snippet = p.text.replace(/\s+/g, " ").trim().slice(0, 220);
    const matched = scoreMatches(`${p.title || ""} ${p.text.slice(0, 4000)}`);

    out.push({
      title: (p.title || `${p.sourceName} — Live Opportunities`).slice(0, 120),
      organization: p.sourceName,
      type: inferType(p.url, snippet),
      mode: inferMode(snippet),
      location: "India / Online",
      deadline_text: "Not listed",
      deadline_iso: null,
      eligibility: "Check official portal for open listings",
      stipend_or_prize: extractStipendOrPrize(p.text.slice(0, 4000)),
      link: p.url,
      evidence: snippet.slice(0, 180),
      keyword_matches: matched,
      fit_score: Math.min(10, Math.max(4, 4 + matched.length)),
      why_it_fits:
        matched.length > 0
          ? `Live ${p.sourceName} page matching: ${matched.slice(0, 4).join(", ")}.`
          : `Live opportunity portal (${p.sourceName}) fetched for your selected category.`,
      source_name: p.sourceName,
    });
  }

  return out;
}

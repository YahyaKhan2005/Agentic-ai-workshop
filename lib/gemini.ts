import { GoogleGenAI } from "@google/genai";
import { ALL_CATEGORIES, type OpportunityCategory } from "@/config/sources";
import { Semaphore } from "./concurrency";
import { getEnvVar } from "./env";
import type { TinyFishSearchResult } from "./tinyfish";
import type { Opportunity, UnderstoodProfile } from "./types";

const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

// Free-tier OpenRouter & Gemini models have strict RPM limits; cap concurrency at 2.
const openRouterLimiter = new Semaphore(2);
const geminiLimiter = new Semaphore(2);

export class GeminiApiError extends Error {
  constructor(
    public readonly friendlyMessage: string,
    public readonly status?: number
  ) {
    super(friendlyMessage);
    this.name = "GeminiApiError";
  }
}

function parseKeyList(...envNames: string[]): string[] {
  const keys: string[] = [];
  for (const name of envNames) {
    const raw = getEnvVar(name);
    if (!raw) continue;
    for (const part of raw.split(",")) {
      const k = part.trim();
      if (k && !/^your_.*_here$/i.test(k) && !keys.includes(k)) {
        keys.push(k);
      }
    }
  }
  return keys;
}

function getOpenRouterConfig(): { apiKeys: string[]; model: string } | null {
  const apiKeys = parseKeyList("OPENROUTER_API_KEYS", "OPENROUTER_API_KEY");
  if (apiKeys.length === 0) return null;
  const model = getEnvVar("OPENROUTER_MODEL") || DEFAULT_OPENROUTER_MODEL;
  return { apiKeys, model };
}

function getGeminiConfig(): { apiKeys: string[]; model: string } {
  const apiKeys = parseKeyList("GEMINI_API_KEYS", "GEMINI_API_KEY");
  if (apiKeys.length === 0) {
    throw new GeminiApiError(
      "Your LLM API key looks wrong (set OPENROUTER_API_KEY or GEMINI_API_KEY in .env.local)",
      401
    );
  }
  const model = getEnvVar("GEMINI_MODEL") || DEFAULT_GEMINI_MODEL;
  return { apiKeys, model };
}

function parseLlmJson<T>(rawText: string): T {
  let cleaned = rawText.trim();
  // Strip markdown code fences if a model wraps JSON in ```json ... ```
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Fallback: extract first JSON array or object block
    const firstBrace = cleaned.indexOf("{");
    const firstBracket = cleaned.indexOf("[");
    const start =
      firstBrace === -1
        ? firstBracket
        : firstBracket === -1
          ? firstBrace
          : Math.min(firstBrace, firstBracket);
    const end = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as T;
    }
    throw new Error("Model did not return valid JSON");
  }
}

let openRouterKeyIdx = 0;
let geminiKeyIdx = 0;

async function generateJsonWithOpenRouter<T>(
  prompt: string,
  apiKeys: string[],
  model: string
): Promise<T> {
  return openRouterLimiter.run(async () => {
    const startIdx = openRouterKeyIdx % apiKeys.length;
    let lastError: GeminiApiError | null = null;

    for (let offset = 0; offset < apiKeys.length; offset++) {
      const idx = (startIdx + offset) % apiKeys.length;
      const apiKey = apiKeys[idx];

      const callOpenRouter = async (): Promise<Response> =>
        fetch(OPENROUTER_CHAT_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost:3000",
            "X-Title": "Opportunity Radar",
          },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "system",
                content:
                  "You are a precise JSON extraction assistant. Always respond with valid raw JSON only—no markdown fences, no commentary.",
              },
              { role: "user", content: prompt },
            ],
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(90_000),
        });

      const retryDelaysMs = apiKeys.length > 1 ? [2_000] : [3_000, 6_000, 10_000];
      let res = await callOpenRouter();

      for (const delay of retryDelaysMs) {
        if (
          res.status !== 429 &&
          res.status !== 502 &&
          res.status !== 503 &&
          res.status !== 504
        ) {
          break;
        }
        if (res.status === 429) {
          const peekBody = await res.clone().text().catch(() => "");
          if (peekBody.includes("free-models-per-day")) {
            lastError = new GeminiApiError(
              "OpenRouter daily free limit (50 requests/day) reached. Use GEMINI_API_KEY in .env.local or add credits on OpenRouter.",
              429
            );
            break;
          }
        }
        console.warn(
          `[OpenRouter] Key #${idx + 1} hit ${res.status}; retrying in ${delay / 1000}s...`
        );
        await new Promise((r) => setTimeout(r, delay));
        res = await callOpenRouter();
      }

      if (res.ok) {
        openRouterKeyIdx = (idx + 1) % apiKeys.length;
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const rawText = data?.choices?.[0]?.message?.content?.trim() ?? "";
        if (!rawText) {
          throw new Error("Empty OpenRouter response");
        }
        return parseLlmJson<T>(rawText);
      }

      if (res.status === 401 || res.status === 403) {
        lastError = new GeminiApiError("Your OpenRouter API key looks wrong", res.status);
      } else if (res.status === 402) {
        lastError = new GeminiApiError("OpenRouter credits exhausted", res.status);
      } else if (res.status === 429 && !lastError) {
        lastError = new GeminiApiError("OpenRouter: Too many requests, wait a minute", res.status);
      } else if (!lastError) {
        lastError = new GeminiApiError(
          `OpenRouter is temporarily busy (${res.status}). Please try again in a moment.`,
          res.status
        );
      }

      if (offset < apiKeys.length - 1) {
        console.warn(`[OpenRouter] Rotating from key #${idx + 1} to next key...`);
      }
    }

    throw lastError ?? new GeminiApiError("OpenRouter request failed", 500);
  });
}

async function generateJson<T>(prompt: string): Promise<T> {
  const openRouter = getOpenRouterConfig();
  if (openRouter) {
    try {
      return await generateJsonWithOpenRouter<T>(prompt, openRouter.apiKeys, openRouter.model);
    } catch (err) {
      const hasGemini = parseKeyList("GEMINI_API_KEYS", "GEMINI_API_KEY").length > 0;
      if (hasGemini && err instanceof GeminiApiError && (err.status === 429 || (err.status ?? 0) >= 500)) {
        console.warn("[LLM] OpenRouter rate-limited/unavailable; falling back to Gemini...");
      } else {
        throw err;
      }
    }
  }

  const { apiKeys, model } = getGeminiConfig();

  return geminiLimiter.run(async () => {
    const startIdx = geminiKeyIdx % apiKeys.length;
    let lastErr: unknown;

    for (let offset = 0; offset < apiKeys.length; offset++) {
      const idx = (startIdx + offset) % apiKeys.length;
      const ai = new GoogleGenAI({ apiKey: apiKeys[idx] });

      const callModel = async () => {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
          },
        });
        const rawText = response.text?.trim() ?? "";
        if (!rawText) {
          throw new Error("Empty Gemini response");
        }
        return parseLlmJson<T>(rawText);
      };

      const retryDelaysMs = apiKeys.length > 1 ? [2_000] : [4_000, 8_000, 15_000];
      let succeeded = false;

      for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
        try {
          const result = await callModel();
          geminiKeyIdx = (idx + 1) % apiKeys.length;
          succeeded = true;
          return result;
        } catch (err: unknown) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          const status = (err as { status?: number })?.status;
          if (status === 401 || status === 403 || msg.includes("API_KEY_INVALID")) {
            lastErr = new GeminiApiError("Your Gemini API key looks wrong", 401);
            break;
          }

          if (
            (status === 429 || msg.includes("RESOURCE_EXHAUSTED")) &&
            (msg.includes("PerDay") || msg.includes("free_tier_requests"))
          ) {
            lastErr = new GeminiApiError("Gemini: Too many requests, wait a minute", 429);
            break;
          }

          const isTransient =
            status === 429 ||
            status === 503 ||
            msg.includes("RESOURCE_EXHAUSTED") ||
            msg.includes("UNAVAILABLE");

          if (isTransient && attempt < retryDelaysMs.length) {
            const delay = retryDelaysMs[attempt];
            console.warn(
              `[Gemini] Key #${idx + 1} hit transient rate-limit/503; retrying in ${delay / 1000}s...`
            );
            await new Promise((r) => setTimeout(r, delay));
            continue;
          }
          break;
        }
      }

      if (!succeeded && offset < apiKeys.length - 1) {
        console.warn(`[Gemini] Rotating from key #${idx + 1} to next key...`);
      }
    }

    if (lastErr instanceof GeminiApiError) throw lastErr;
    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    if (msg.includes("503") || msg.includes("UNAVAILABLE")) {
      throw new GeminiApiError(
        "Gemini is temporarily busy (503). Please try again in a moment.",
        503
      );
    }
    if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
      throw new GeminiApiError("Gemini: Too many requests, wait a minute", 429);
    }
    throw lastErr;
  });
}

export async function understandUserWithGemini(
  lookingFor: string,
  profile: string,
  selectedCategories: OpportunityCategory[],
  todayIso: string
): Promise<UnderstoodProfile> {
  const categoryInstruction =
    selectedCategories.length > 0
      ? `The user selected these categories: ${selectedCategories.join(", ")}. Keep "categories" within these or closely matching ones.`
      : `Pick the most relevant categories from: ${ALL_CATEGORIES.join(", ")}.`;

  const prompt = `You are helping an Indian college student find currently open opportunities as of today (${todayIso}).

Student's goal: "${lookingFor}"
Student's profile: "${profile}"
${categoryInstruction}

Return a JSON object with:
{
  "categories": [1 to 4 categories from: ${ALL_CATEGORIES.map((c) => `"${c}"`).join(", ")}],
  "keywords": [5 to 8 specific keywords, e.g. "machine learning", "NLP", "Python", "stipend"],
  "skills": [list of technical/relevant skills inferred from their profile],
  "level": "1st year" | "2nd year" | "3rd year" | "final year" | "graduate",
  "location_preference": "remote" | "<city>" | "any",
  "search_queries": [5 short, specific search queries combining keywords with opportunity words like "internship apply", "hackathon registration open", "scholarship 2026-27 last date", "fellowship 2027 apply"]
}`;

  const parsed = await generateJson<Partial<UnderstoodProfile>>(prompt);
  const validCategories = (parsed.categories ?? []).filter((c): c is OpportunityCategory =>
    ALL_CATEGORIES.includes(c as OpportunityCategory)
  );

  return {
    categories:
      selectedCategories.length > 0
        ? selectedCategories
        : validCategories.length > 0
          ? validCategories
          : ALL_CATEGORIES,
    keywords: Array.isArray(parsed.keywords) ? parsed.keywords.slice(0, 8) : [],
    skills: Array.isArray(parsed.skills) ? parsed.skills : [],
    level: parsed.level || "undergraduate",
    location_preference: parsed.location_preference || "any",
    search_queries: Array.isArray(parsed.search_queries)
      ? parsed.search_queries.slice(0, 5)
      : [lookingFor],
  };
}

export interface TriagedUrl {
  url: string;
  reason: string;
}

export async function triageSearchResultsWithGemini(
  results: TinyFishSearchResult[],
  keywords: string[],
  todayIso: string
): Promise<TriagedUrl[]> {
  if (results.length === 0) return [];

  const compact = results.map((r, idx) => ({
    idx,
    title: r.title,
    snippet: r.snippet,
    url: r.url,
    date: r.date ?? null,
  }));

  const prompt = `Today's date is ${todayIso}.
Keywords: ${keywords.join(", ")}

Review these search results and pick up to 8 most promising URLs that look like a SPECIFIC opportunity page or a live listing page for Indian college students.
REJECT listicles ("top 10", "best", "how to", "tips"), news recaps, winners/results pages, and anything clearly past its date.

Search results:
${JSON.stringify(compact, null, 2)}

Return a JSON array of objects:
[{ "url": "...", "reason": "short reason why this is a live/specific opportunity page" }]`;

  const parsed = await generateJson<TriagedUrl[]>(prompt);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item) => item && typeof item.url === "string" && item.url.startsWith("http"))
    .slice(0, 8);
}

export async function extractOpportunitiesWithGemini(
  pageText: string,
  pageUrl: string,
  sourceName: string,
  todayIso: string,
  keywords: string[],
  profile: string
): Promise<Opportunity[]> {
  const snippet = pageText.slice(0, 20_000);
  const prompt = `Today's date is ${todayIso}.
Source: ${sourceName} (${pageUrl})
User keywords: ${keywords.join(", ")}
Student profile: ${profile}

Extract ONLY real, specific opportunities that are currently open or upcoming as of today (${todayIso}). Ignore ads, navigation, and expired items. If the page only shows past dates or the program is between cycles, return an empty array []. NEVER invent or guess deadlines.

Return a JSON array (max 10 items):
[
  {
    "title": "string",
    "organization": "string",
    "type": "Internship" | "Hackathon" | "Competition" | "Scholarship" | "Fellowship" | "Open Source",
    "mode": "Online" | "In-person" | "Hybrid" | "Remote" | "Unknown",
    "location": "string (e.g. Remote, Bengaluru, India, Online)",
    "deadline_text": "string (exact deadline text or 'Not listed')",
    "deadline_iso": "YYYY-MM-DD" or null,
    "eligibility": "one line describing who can apply",
    "stipend_or_prize": "string or null",
    "link": "the specific opportunity URL if present in the page, otherwise ${pageUrl}",
    "evidence": "short quote from the page showing the deadline or open status",
    "keyword_matches": ["which user keywords it matches"],
    "fit_score": 1 to 10 integer based on keywords, skills, level, location,
    "why_it_fits": "one sentence written directly to the student"
  }
]

Page content:
${snippet}`;

  const parsed = await generateJson<Array<Partial<Opportunity>>>(prompt);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter((item) => item && typeof item.title === "string" && item.title.trim().length > 0)
    .slice(0, 10)
    .map((item) => ({
      title: String(item.title).trim(),
      organization: String(item.organization || sourceName).trim(),
      type: normalizeType(item.type),
      mode: normalizeMode(item.mode),
      location: String(item.location || "India / Online").trim(),
      deadline_text: String(item.deadline_text || "Not listed").trim(),
      deadline_iso: isValidIsoDate(item.deadline_iso) ? item.deadline_iso : null,
      eligibility: String(item.eligibility || "Check official link").trim(),
      stipend_or_prize: item.stipend_or_prize ? String(item.stipend_or_prize).trim() : null,
      link:
        typeof item.link === "string" && item.link.startsWith("http")
          ? item.link.trim()
          : pageUrl,
      evidence: String(item.evidence || "").trim(),
      keyword_matches: Array.isArray(item.keyword_matches)
        ? item.keyword_matches.map(String)
        : [],
      fit_score: Math.min(10, Math.max(1, Math.round(Number(item.fit_score) || 5))),
      why_it_fits: String(item.why_it_fits || "Matches your profile and interests.").trim(),
      source_name: sourceName,
    }));
}

function normalizeType(t: unknown): Opportunity["type"] {
  const allowed: Opportunity["type"][] = [
    "Internship",
    "Hackathon",
    "Competition",
    "Scholarship",
    "Fellowship",
    "Open Source",
  ];
  return allowed.includes(t as Opportunity["type"])
    ? (t as Opportunity["type"])
    : "Competition";
}

function normalizeMode(m: unknown): Opportunity["mode"] {
  const allowed: Opportunity["mode"][] = [
    "Online",
    "In-person",
    "Hybrid",
    "Remote",
    "Unknown",
  ];
  return allowed.includes(m as Opportunity["mode"])
    ? (m as Opportunity["mode"])
    : "Unknown";
}

function isValidIsoDate(d: unknown): d is string {
  return typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
}

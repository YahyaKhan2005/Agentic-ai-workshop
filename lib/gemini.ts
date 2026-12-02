import { GoogleGenAI } from "@google/genai";
import { ALL_CATEGORIES, type OpportunityCategory } from "@/config/sources";
import { getEnvVar } from "./env";
import type { TinyFishSearchResult } from "./tinyfish";
import type { Opportunity, UnderstoodProfile } from "./types";

const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

export class GeminiApiError extends Error {
  constructor(
    public readonly friendlyMessage: string,
    public readonly status?: number
  ) {
    super(friendlyMessage);
    this.name = "GeminiApiError";
  }
}

function getOpenRouterConfig(): { apiKey: string; model: string } | null {
  const apiKey = getEnvVar("OPENROUTER_API_KEY");
  if (!apiKey || apiKey === "your_openrouter_api_key_here") {
    return null;
  }
  const model = getEnvVar("OPENROUTER_MODEL") || DEFAULT_OPENROUTER_MODEL;
  return { apiKey, model };
}

function getGeminiClient(): { ai: GoogleGenAI; model: string } {
  const apiKey = getEnvVar("GEMINI_API_KEY");
  if (!apiKey || apiKey === "your_gemini_api_key_here") {
    throw new GeminiApiError(
      "Your LLM API key looks wrong (set OPENROUTER_API_KEY or GEMINI_API_KEY in .env.local)",
      401
    );
  }
  const model = getEnvVar("GEMINI_MODEL") || DEFAULT_GEMINI_MODEL;
  return { ai: new GoogleGenAI({ apiKey }), model };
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

async function generateJsonWithOpenRouter<T>(
  prompt: string,
  apiKey: string,
  model: string
): Promise<T> {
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

  let res = await callOpenRouter();
  if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
    console.warn(`[OpenRouter] Transient status ${res.status}; retrying in 2s...`);
    await new Promise((r) => setTimeout(r, 2_000));
    res = await callOpenRouter();
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new GeminiApiError("Your OpenRouter API key looks wrong", res.status);
    }
    if (res.status === 402) {
      throw new GeminiApiError("OpenRouter credits exhausted", res.status);
    }
    if (res.status === 429) {
      throw new GeminiApiError("Too many requests, wait a minute", res.status);
    }
    throw new GeminiApiError(
      `OpenRouter is temporarily busy (${res.status}). Please try again in a moment.`,
      res.status
    );
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawText = data?.choices?.[0]?.message?.content?.trim() ?? "";
  if (!rawText) {
    throw new Error("Empty OpenRouter response");
  }
  return parseLlmJson<T>(rawText);
}

async function generateJson<T>(prompt: string): Promise<T> {
  const openRouter = getOpenRouterConfig();
  if (openRouter) {
    return generateJsonWithOpenRouter<T>(prompt, openRouter.apiKey, openRouter.model);
  }

  const { ai, model } = getGeminiClient();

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

  try {
    return await callModel();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("503") || msg.includes("UNAVAILABLE")) {
      console.warn("[Gemini] Model temporarily unavailable (503); retrying in 2s...");
      await new Promise((r) => setTimeout(r, 2_000));
      try {
        return await callModel();
      } catch (retryErr: unknown) {
        const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        if (retryMsg.includes("503") || retryMsg.includes("UNAVAILABLE")) {
          throw new GeminiApiError(
            "Gemini is temporarily busy (503). Please try again in a moment.",
            503
          );
        }
        throw retryErr;
      }
    }
    if (msg.includes("401") || msg.includes("403") || msg.includes("API_KEY_INVALID")) {
      throw new GeminiApiError("Your Gemini API key looks wrong", 401);
    }
    if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
      throw new GeminiApiError("Too many requests, wait a minute", 429);
    }
    throw err;
  }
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

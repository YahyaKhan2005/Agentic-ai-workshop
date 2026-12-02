"use client";

import {
  AlertCircle,
  Moon,
  Radar,
  Search,
  Sparkles,
  Sun,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { OpportunityCard } from "@/components/OpportunityCard";
import { ProgressTracker, type ReadingPill } from "@/components/ProgressTracker";
import { SourcesPanel } from "@/components/SourcesPanel";
import {
  ALL_CATEGORIES,
  type OpportunityCategory,
  type OpportunityType,
} from "@/config/sources";
import type {
  Opportunity,
  PipelineStepId,
  RadarSSEEvent,
  SourceStatusEntry,
  UnderstoodProfile,
} from "@/lib/types";

const EXAMPLES = [
  {
    label: "Paid AI/ML internship, 3rd year B.Tech",
    lookingFor: "Paid AI/ML internship, remote or Bengaluru",
    profile:
      "3rd year B.Tech CSE student in Pune. Skills: Python, PyTorch, NLP, FastAPI, Git. Looking for summer or remote research/engineering internships.",
    categories: ["Internships"] as OpportunityCategory[],
  },
  {
    label: "Hackathons for beginners in web dev",
    lookingFor: "Beginner-friendly web dev or AI hackathons with prizes",
    profile:
      "2nd year B.E. IT student in Mumbai. Skills: React, Next.js, TypeScript, Tailwind CSS, Node.js. Interested in building full-stack projects.",
    categories: ["Hackathons"] as OpportunityCategory[],
  },
  {
    label: "Scholarships for engineering students",
    lookingFor: "Merit or need-based scholarships and fellowships for engineering students",
    profile:
      "1st year B.Tech ECE student from a Tier-2 college in Jaipur. Strong academics, interested in embedded systems and robotics.",
    categories: ["Scholarships", "Fellowships"] as OpportunityCategory[],
  },
];

const OPPORTUNITY_TYPES: OpportunityType[] = [
  "Internship",
  "Hackathon",
  "Competition",
  "Scholarship",
  "Fellowship",
  "Open Source",
];

function isClosingWithinDays(isoDate: string | null, days: number): boolean {
  if (!isoDate) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(`${isoDate}T00:00:00`);
  const diff = Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  return diff >= 0 && diff <= days;
}

export default function HomePage() {
  const [dark, setDark] = useState(false);
  const [lookingFor, setLookingFor] = useState("");
  const [profile, setProfile] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<OpportunityCategory[]>([]);

  const [isRunning, setIsRunning] = useState(false);
  const [currentStep, setCurrentStep] = useState<PipelineStepId | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [understood, setUnderstood] = useState<UnderstoodProfile | null>(null);
  const [readingPills, setReadingPills] = useState<ReadingPill[]>([]);
  const [sources, setSources] = useState<SourceStatusEntry[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [droppedExpiredCount, setDroppedExpiredCount] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Result filters
  const [typeFilter, setTypeFilter] = useState<OpportunityType | "All">("All");
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"fit" | "deadline">("fit");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const toggleDark = () => {
    setDark((prev) => !prev);
  };

  const toggleCategory = (cat: OpportunityCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const applyExample = (ex: (typeof EXAMPLES)[number]) => {
    setLookingFor(ex.lookingFor);
    setProfile(ex.profile);
    setSelectedCategories(ex.categories);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookingFor.trim() || isRunning) return;

    setIsRunning(true);
    setHasSearched(true);
    setErrorMessage(null);
    setCurrentStep("understanding");
    setStatusMessage("Starting Opportunity Radar...");
    setUnderstood(null);
    setReadingPills([]);
    setOpportunities([]);
    setDroppedExpiredCount(0);
    setTypeFilter("All");
    setClosingSoonOnly(false);

    try {
      const res = await fetch("/api/radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lookingFor,
          profile,
          categories: selectedCategories,
        }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || "Couldn't reach TinyFish");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";

        for (const chunk of chunks) {
          const line = chunk.trim();
          if (!line.startsWith("data:")) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;

          const event = JSON.parse(jsonStr) as RadarSSEEvent;
          if (event.type === "step") {
            setCurrentStep(event.step);
            setStatusMessage(event.message);
          } else if (event.type === "understood") {
            setUnderstood(event.data);
          } else if (event.type === "reading") {
            setReadingPills(event.urls);
          } else if (event.type === "sources") {
            setSources(event.sources);
          } else if (event.type === "result") {
            setOpportunities(event.opportunities);
            setDroppedExpiredCount(event.droppedExpiredCount);
          } else if (event.type === "error") {
            setErrorMessage(event.message);
          }
        }
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Something went wrong. Please try again."
      );
    } finally {
      setIsRunning(false);
    }
  };

  const filteredOpportunities = useMemo(() => {
    let list = opportunities;
    if (typeFilter !== "All") {
      list = list.filter((o) => o.type === typeFilter);
    }
    if (closingSoonOnly) {
      list = list.filter((o) => isClosingWithinDays(o.deadline_iso, 7));
    }
    return [...list].sort((a, b) => {
      if (sortBy === "deadline") {
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso) return -1;
        if (b.deadline_iso) return 1;
        return b.fit_score - a.fit_score;
      }
      if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
      if (a.deadline_iso && b.deadline_iso) {
        return a.deadline_iso.localeCompare(b.deadline_iso);
      }
      if (a.deadline_iso) return -1;
      if (b.deadline_iso) return 1;
      return 0;
    });
  }, [opportunities, typeFilter, closingSoonOnly, sortBy]);

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top bar */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 backdrop-blur sticky top-0 z-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <Radar className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            <span>Opportunity Radar</span>
          </div>
          <button
            type="button"
            onClick={toggleDark}
            aria-label="Toggle dark mode"
            className="rounded-xl border border-slate-200 dark:border-slate-700 p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 sm:px-6 py-8 sm:py-10 space-y-8 flex-1">
        {/* Hero + Form */}
        <section className="space-y-6">
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white">
              Opportunity Radar
            </h1>
            <p className="text-slate-600 dark:text-slate-400 text-base sm:text-lg">
              Live opportunities from 20 trusted sources, matched to you
            </p>
          </div>

          <form
            onSubmit={handleSearch}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-sm space-y-5"
          >
            {/* Example buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                Try an example:
              </span>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => applyExample(ex)}
                  className="rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors"
                >
                  {ex.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="lookingFor"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                >
                  What are you looking for?
                </label>
                <input
                  id="lookingFor"
                  type="text"
                  required
                  value={lookingFor}
                  onChange={(e) => setLookingFor(e.target.value)}
                  placeholder='e.g. "paid ML internship, remote, or AI hackathons"'
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="profile"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                >
                  About you
                </label>
                <textarea
                  id="profile"
                  rows={3}
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                  placeholder="Course, year, college/city, skills, interests (e.g. 3rd year B.Tech CSE in Delhi, Python, React, ML)"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>

            {/* Category chips */}
            <div className="space-y-2">
              <span className="block text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Categories (optional — leave on All to let AI decide)
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCategories([])}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold border transition-colors ${
                    selectedCategories.length === 0
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300"
                  }`}
                >
                  All
                </button>
                {ALL_CATEGORIES.map((cat) => {
                  const active = selectedCategories.includes(cat);
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => toggleCategory(cat)}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-semibold border transition-colors ${
                        active
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300"
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isRunning || !lookingFor.trim()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed px-6 py-3 text-sm font-semibold text-white shadow-sm transition-colors w-full sm:w-auto"
              >
                <Search className="h-4 w-4" />
                {isRunning ? "Scanning live sources..." : "Find opportunities"}
              </button>
            </div>
          </form>
        </section>

        {/* Friendly error */}
        {errorMessage && (
          <div className="flex items-center gap-3 rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
            <AlertCircle className="h-5 w-5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Live SSE Progress */}
        <ProgressTracker
          currentStep={currentStep}
          statusMessage={statusMessage}
          understood={understood}
          readingPills={readingPills}
        />

        {/* Results */}
        {hasSearched && !isRunning && !errorMessage && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                  {filteredOpportunities.length} open{" "}
                  {filteredOpportunities.length === 1 ? "opportunity" : "opportunities"}
                </h2>
                {droppedExpiredCount > 0 && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Filtered out {droppedExpiredCount} expired{" "}
                    {droppedExpiredCount === 1 ? "listing" : "listings"}
                  </p>
                )}
              </div>

              {/* Filters & Sort */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setClosingSoonOnly((v) => !v)}
                  className={`rounded-full px-3 py-1 text-xs font-medium border transition-colors ${
                    closingSoonOnly
                      ? "bg-rose-600 text-white border-rose-600"
                      : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                  }`}
                >
                  Closing soon (7d)
                </button>

                <select
                  aria-label="Sort opportunities"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as "fit" | "deadline")}
                  className="rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 focus:outline-none"
                >
                  <option value="fit">Sort: Best match</option>
                  <option value="deadline">Sort: Nearest deadline</option>
                </select>
              </div>
            </div>

            {/* Type filter chips */}
            {opportunities.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setTypeFilter("All")}
                  className={`rounded-full px-3 py-1 text-xs font-medium border transition-colors ${
                    typeFilter === "All"
                      ? "bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100"
                      : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                  }`}
                >
                  All ({opportunities.length})
                </button>
                {OPPORTUNITY_TYPES.map((t) => {
                  const count = opportunities.filter((o) => o.type === t).length;
                  if (count === 0) return null;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTypeFilter(t)}
                      className={`rounded-full px-3 py-1 text-xs font-medium border transition-colors ${
                        typeFilter === t
                          ? "bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100"
                          : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                      }`}
                    >
                      {t} ({count})
                    </button>
                  );
                })}
              </div>
            )}

            {/* Cards grid or friendly empty state */}
            {filteredOpportunities.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredOpportunities.map((opp, idx) => (
                  <OpportunityCard
                    key={`${opp.title}-${opp.organization}-${idx}`}
                    opportunity={opp}
                  />
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
                <p className="text-base font-semibold text-slate-800 dark:text-slate-200">
                  No currently open opportunities matched your filters
                </p>
                <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  Try broadening your keywords, selecting &ldquo;All&rdquo; categories, or
                  turning off the &ldquo;Closing soon&rdquo; filter.
                </p>
              </div>
            )}
          </section>
        )}

        {/* Collapsible Sources Panel */}
        <SourcesPanel sources={sources} />
      </main>
    </div>
  );
}

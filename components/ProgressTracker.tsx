"use client";

import { CheckCircle2, Circle, Loader2 } from "lucide-react";
import type { PipelineStepId, UnderstoodProfile } from "@/lib/types";

const STEPS: { id: PipelineStepId; label: string }[] = [
  { id: "understanding", label: "Understanding you" },
  { id: "searching", label: "Searching trusted sites" },
  { id: "reading", label: "Reading pages" },
  { id: "matching", label: "Matching" },
  { id: "done", label: "Done" },
];

export interface ReadingPill {
  url: string;
  label: string;
  status: "loading" | "ok" | "thin" | "failed";
}

interface ProgressTrackerProps {
  currentStep: PipelineStepId | null;
  statusMessage: string;
  understood: UnderstoodProfile | null;
  readingPills: ReadingPill[];
}

export function ProgressTracker({
  currentStep,
  statusMessage,
  understood,
  readingPills,
}: ProgressTrackerProps) {
  if (!currentStep) return null;

  const currentIndex = STEPS.findIndex((s) => s.id === currentStep);

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
          {statusMessage}
        </p>
      </div>

      {/* Stepper */}
      <ol className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {STEPS.map((step, idx) => {
          const isCompleted =
            currentStep === "done" ? true : idx < currentIndex;
          const isActive = currentStep !== "done" && idx === currentIndex;

          return (
            <li
              key={step.id}
              className={`flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium border transition-colors ${
                isCompleted
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : isActive
                    ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"
                    : "border-slate-200 bg-slate-50 text-slate-400 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-500"
              }`}
            >
              {isCompleted ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : isActive ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              ) : (
                <Circle className="h-4 w-4 shrink-0" />
              )}
              <span className="truncate">{step.label}</span>
            </li>
          );
        })}
      </ol>

      {/* Extracted keywords */}
      {understood && understood.keywords.length > 0 && (
        <div className="pt-1">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            What the AI understood
          </p>
          <div className="flex flex-wrap gap-1.5">
            {understood.keywords.map((kw) => (
              <span
                key={kw}
                className="inline-flex items-center rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:text-indigo-300"
              >
                {kw}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Reading pills */}
      {readingPills.length > 0 && (
        <div className="pt-1">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            Pages scanned ({readingPills.length})
          </p>
          <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
            {readingPills.map((pill) => {
              const dotClass =
                pill.status === "ok"
                  ? "bg-emerald-500"
                  : pill.status === "thin"
                    ? "bg-amber-500"
                    : pill.status === "failed"
                      ? "bg-rose-500"
                      : "bg-indigo-500 animate-pulse";
              return (
                <span
                  key={pill.url}
                  title={pill.url}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-2.5 py-0.5 text-xs text-slate-700 dark:text-slate-300"
                >
                  <span className={`h-2 w-2 rounded-full ${dotClass}`} />
                  <span className="max-w-[160px] truncate">{pill.label}</span>
                </span>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

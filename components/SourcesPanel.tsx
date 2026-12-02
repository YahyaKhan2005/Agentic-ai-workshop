"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { TRUSTED_SOURCES } from "@/config/sources";
import type { SourceStatusEntry } from "@/lib/types";

export function SourcesPanel({ sources }: { sources: SourceStatusEntry[] }) {
  const [open, setOpen] = useState(false);

  const displaySources: SourceStatusEntry[] =
    sources.length > 0
      ? sources
      : TRUSTED_SOURCES.map((s) => ({
          ...s,
          status: "unused",
          chars: 0,
          opportunitiesFound: 0,
        }));

  const okCount = displaySources.filter((s) => s.status === "ok").length;

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-5 py-3.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
      >
        <div className="flex items-center gap-2.5">
          <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            Sources ({displaySources.length})
          </span>
          {sources.length > 0 && (
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {okCount} healthy
            </span>
          )}
        </div>
        {open ? (
          <ChevronUp className="h-4 w-4 text-slate-500" />
        ) : (
          <ChevronDown className="h-4 w-4 text-slate-500" />
        )}
      </button>

      {open && (
        <div className="border-t border-slate-200 dark:border-slate-800 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {displaySources.map((src) => {
            const dotColor =
              src.status === "ok"
                ? "bg-emerald-500"
                : src.status === "thin"
                  ? "bg-amber-500"
                  : src.status === "failed"
                    ? "bg-rose-500"
                    : "bg-slate-300 dark:bg-slate-600";

            return (
              <a
                key={src.name}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`h-2.5 w-2.5 rounded-full shrink-0 ${dotColor}`}
                    title={`Status: ${src.status}`}
                  />
                  <div className="min-w-0">
                    <p className="font-medium text-slate-800 dark:text-slate-200 truncate">
                      {src.name}
                    </p>
                    <p className="text-[11px] text-slate-400 truncate">
                      {src.category}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  {src.opportunitiesFound}
                </span>
              </a>
            );
          })}
        </div>
      )}
    </section>
  );
}

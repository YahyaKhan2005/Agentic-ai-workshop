"use client";

import { Calendar, ExternalLink, MapPin, Award, UserCheck } from "lucide-react";
import type { OpportunityType } from "@/config/sources";
import type { Opportunity } from "@/lib/types";

const TYPE_BADGE_CLASSES: Record<OpportunityType, string> = {
  Internship:
    "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800",
  Hackathon:
    "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-800",
  Competition:
    "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
  Scholarship:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  Fellowship:
    "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800",
  "Open Source":
    "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
};

function daysUntil(isoDate: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(`${isoDate}T00:00:00`);
  return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export function OpportunityCard({ opportunity }: { opportunity: Opportunity }) {
  const daysLeft = opportunity.deadline_iso
    ? daysUntil(opportunity.deadline_iso)
    : null;
  const isClosingSoon = daysLeft !== null && daysLeft <= 7;

  const scoreClass =
    opportunity.fit_score >= 8
      ? "bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700"
      : opportunity.fit_score >= 5
        ? "bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700"
        : "bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700";

  return (
    <article className="flex flex-col justify-between rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm hover:shadow-md transition-shadow">
      <div className="space-y-3">
        {/* Top row: Type badge + Fit score circle */}
        <div className="flex items-start justify-between gap-3">
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
              TYPE_BADGE_CLASSES[opportunity.type]
            }`}
          >
            {opportunity.type}
          </span>
          <div
            title={`Profile fit score: ${opportunity.fit_score}/10`}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-sm font-bold ${scoreClass}`}
          >
            {opportunity.fit_score}
          </div>
        </div>

        {/* Title & Organization */}
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
            {opportunity.title}
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            {opportunity.organization}
          </p>
        </div>

        {/* Meta lines */}
        <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
          <div className="flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span>
              {opportunity.mode} · {opportunity.location}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <Calendar
              className={`h-3.5 w-3.5 shrink-0 ${
                isClosingSoon
                  ? "text-rose-500"
                  : opportunity.deadline_iso
                    ? "text-slate-400"
                    : "text-slate-400"
              }`}
            />
            {opportunity.deadline_iso ? (
              <span
                className={
                  isClosingSoon
                    ? "font-semibold text-rose-600 dark:text-rose-400"
                    : "text-slate-700 dark:text-slate-300"
                }
              >
                Deadline: {opportunity.deadline_text} ({opportunity.deadline_iso})
                {daysLeft !== null && daysLeft >= 0
                  ? ` · ${daysLeft === 0 ? "Today" : `${daysLeft}d left`}`
                  : ""}
              </span>
            ) : (
              <span className="text-slate-400 dark:text-slate-500">
                Deadline not listed - check link
              </span>
            )}
          </div>

          {opportunity.stipend_or_prize && (
            <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300 font-medium">
              <Award className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
              <span>{opportunity.stipend_or_prize}</span>
            </div>
          )}

          <div className="flex items-start gap-1.5">
            <UserCheck className="h-3.5 w-3.5 shrink-0 text-slate-400 mt-0.5" />
            <span>{opportunity.eligibility}</span>
          </div>
        </div>

        {/* Why it fits */}
        <p className="text-xs italic text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 rounded-xl px-3 py-2 border border-slate-100 dark:border-slate-800">
          {opportunity.why_it_fits}
        </p>

        {/* Matched keywords */}
        {opportunity.keyword_matches.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {opportunity.keyword_matches.slice(0, 5).map((kw) => (
              <span
                key={kw}
                className="rounded-md bg-indigo-50 dark:bg-indigo-950/50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:text-indigo-300"
              >
                {kw}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
        <span className="text-xs text-slate-400 dark:text-slate-500 truncate">
          via {opportunity.source_name}
        </span>
        <a
          href={opportunity.link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-1.5 text-xs font-semibold transition-colors shrink-0"
        >
          Apply / View
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
    </article>
  );
}

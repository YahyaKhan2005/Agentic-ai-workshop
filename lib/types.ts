import type { OpportunityCategory, OpportunityType } from "@/config/sources";

export interface RadarRequestInput {
  lookingFor: string;
  profile: string;
  categories?: OpportunityCategory[];
}

export interface UnderstoodProfile {
  categories: OpportunityCategory[];
  keywords: string[];
  skills: string[];
  level: string;
  location_preference: string;
  search_queries: string[];
}

export interface Opportunity {
  title: string;
  organization: string;
  type: OpportunityType;
  mode: "Online" | "In-person" | "Hybrid" | "Remote" | "Unknown";
  location: string;
  deadline_text: string;
  deadline_iso: string | null;
  eligibility: string;
  stipend_or_prize: string | null;
  link: string;
  evidence: string;
  keyword_matches: string[];
  fit_score: number;
  why_it_fits: string;
  source_name: string;
}

export type SourceHealthStatus = "ok" | "thin" | "failed" | "unused";

export interface SourceStatusEntry {
  name: string;
  url: string;
  domain: string;
  category: OpportunityCategory;
  jsHeavy: boolean;
  status: SourceHealthStatus;
  chars: number;
  opportunitiesFound: number;
}

export type PipelineStepId =
  | "understanding"
  | "searching"
  | "reading"
  | "matching"
  | "done";

export type RadarSSEEvent =
  | { type: "step"; step: PipelineStepId; message: string }
  | { type: "understood"; data: UnderstoodProfile }
  | { type: "reading"; urls: { url: string; label: string; status: "loading" | "ok" | "thin" | "failed" }[] }
  | { type: "sources"; sources: SourceStatusEntry[] }
  | { type: "result"; opportunities: Opportunity[]; droppedExpiredCount: number }
  | { type: "error"; message: string }
  | { type: "done" };

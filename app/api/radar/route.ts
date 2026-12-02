import { ALL_CATEGORIES, type OpportunityCategory } from "@/config/sources";
import { runRadarPipeline } from "@/lib/radar-pipeline";
import type { RadarSSEEvent } from "@/lib/types";

export async function POST(request: Request) {
  let body: {
    lookingFor?: string;
    profile?: string;
    categories?: string[];
  };

  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const lookingFor = typeof body.lookingFor === "string" ? body.lookingFor.trim() : "";
  const profile = typeof body.profile === "string" ? body.profile.trim() : "";

  if (!lookingFor) {
    return Response.json(
      { error: "Please tell us what opportunities you are looking for." },
      { status: 400 }
    );
  }

  const validCategories = Array.isArray(body.categories)
    ? body.categories.filter((c): c is OpportunityCategory =>
        ALL_CATEGORIES.includes(c as OpportunityCategory)
      )
    : [];

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: RadarSSEEvent) => {
        const payload = `data: ${JSON.stringify(event)}\n\n`;
        controller.enqueue(encoder.encode(payload));
      };

      try {
        await runRadarPipeline(
          {
            lookingFor,
            profile,
            categories: validCategories,
          },
          emit
        );
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

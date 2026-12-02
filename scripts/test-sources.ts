import fs from "node:fs";
import path from "node:path";
import { TRUSTED_SOURCES } from "../config/sources";
import { fetchTinyFishUrls, TinyFishApiError } from "../lib/tinyfish";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

async function main() {
  loadEnvLocal();

  console.log(`Testing ${TRUSTED_SOURCES.length} trusted sources with TinyFish Fetch...\n`);
  const urls = TRUSTED_SOURCES.map((s) => s.url);

  try {
    const { pages, failedUrls } = await fetchTinyFishUrls(urls, {
      bypassCache: true,
      purpose: "Health-check trusted student opportunity listing pages",
    });

    const rows = TRUSTED_SOURCES.map((src) => {
      const page = pages.get(src.url);
      const isFailed = failedUrls.has(src.url) || !page;
      const chars = page?.text.length ?? 0;
      const status = isFailed ? "failed" : chars >= 500 ? "ok" : "thin";
      const preview = page?.text
        ? page.text.replace(/\s+/g, " ").trim().slice(0, 120)
        : "";

      return {
        name: src.name,
        status,
        chars,
        preview,
      };
    });

    console.table(rows);

    const okCount = rows.filter((r) => r.status === "ok").length;
    const thinCount = rows.filter((r) => r.status === "thin").length;
    const failedCount = rows.filter((r) => r.status === "failed").length;
    console.log(
      `\nSummary: ${okCount} ok, ${thinCount} thin (<500 chars), ${failedCount} failed.`
    );
  } catch (err) {
    if (err instanceof TinyFishApiError) {
      console.error(`Error: ${err.friendlyMessage}`);
      process.exit(1);
    }
    throw err;
  }
}

main();

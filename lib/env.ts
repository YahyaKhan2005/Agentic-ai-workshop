import fs from "node:fs";
import path from "node:path";

function isPlaceholder(val: string | undefined): boolean {
  return !val || /^your_.*_here$/i.test(val);
}

/**
 * Reads an env var, prioritizing .env.local / lib/.env.local so edits to .env.local
 * take effect immediately even if an older key is set in Windows environment variables.
 */
export function getEnvVar(name: string): string | undefined {
  for (const rel of [".env.local", "lib/.env.local"]) {
    try {
      const fullPath = path.resolve(/*turbopackIgnore: true*/ process.cwd(), rel);
      if (!fs.existsSync(fullPath)) continue;
      const content = fs.readFileSync(fullPath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        if (key === name) {
          const val = line
            .slice(eqIdx + 1)
            .trim()
            .replace(/^["']|["']$/g, "");
          if (val && !isPlaceholder(val)) return val;
        }
      }
    } catch {
      // Ignore file read errors
    }
  }

  const fromProcess = process.env[name]?.trim();
  if (fromProcess && !isPlaceholder(fromProcess)) {
    return fromProcess;
  }

  return undefined;
}

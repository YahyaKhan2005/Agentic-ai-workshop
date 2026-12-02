# Opportunity Radar

**Opportunity Radar** helps Indian college students discover **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs matched to their profile using live web data.

It combines **TinyFish Search & Fetch** (for live, clean web content across 20 curated Indian & global student portals) with **Google Gemini** (`@google/genai`) to understand your profile, triage promising links, extract structured opportunity details, and rank results—all streamed to the UI in real time via Server-Sent Events (SSE). Expired listings are automatically filtered out in code.

## Setup (4 Steps)

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Add your API keys to `.env.local`**
   Copy `.env.example` to `.env.local` and fill in your keys:
   ```env
   TINYFISH_API_KEY=your_tinyfish_api_key_here
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-3.8-flash
   ```

3. **Test the 20 trusted sources**
   ```bash
   npm run test:sources
   ```
   This fetches all 20 source URLs via TinyFish Fetch and prints a table of status (`ok`, `thin`, `failed`), character count, and a 120-character preview.

4. **Start the dev server**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000) in your browser.

## Adding or Removing Sources

All 20 trusted portals live in [`config/sources.ts`](config/sources.ts). Each entry has:

```ts
{
  name: "Devfolio",
  url: "https://devfolio.co/hackathons",
  domain: "devfolio.co",
  category: "Hackathons",
  jsHeavy: false,
}
```

Add, edit, or remove entries in `TRUSTED_SOURCES`—both the search/fetch pipeline and the UI's collapsible **Sources** panel read from this file automatically.

## Note on `jsHeavy` Sources

Sources marked `jsHeavy: true` (such as Hack2skill, DoraHacks, Unstop, Kaggle, and Buddy4Study) rely heavily on client-side JavaScript rendering and may return thin text (`< 500` characters) with TinyFish Fetch. These are prime candidates for upgrading to the **TinyFish Agent API** in a future version.

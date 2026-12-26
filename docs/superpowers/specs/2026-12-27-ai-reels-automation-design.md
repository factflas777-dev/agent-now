# AI News Reels Automation — Design Specification

- **Date:** 2026-12-27
- **Status:** Approved in chat; awaiting owner review of this written spec before implementation planning
- **Working repo name:** `ai-reels`
- **Working brand name:** `AI Brief` (configurable)
- **Timezone:** Asia/Kolkata (IST)
- **Target platforms:** YouTube Shorts and Instagram Reels

---

## 1. Purpose

Build an automated, zero-to-low-cost daily content engine that:

1. Watches a curated set of AI news sources across labs, Big Tech, hardware, open-weight model releases, inference engines, research, open-source repos, product launches and industry press.
2. Uses OpenCode CLI as the editorial brain to select the day's most important stories, choose the right reel format, write original scripts, and fact-check them against captured sources.
3. Produces original, loopable 9:16 AI news reels in an energetic Indian-English creator style, using a synthetic placeholder presenter and open-source TTS until the owner's avatar footage and voice samples are provided.
4. Publishes two reels per day to YouTube Shorts and Instagram Reels:
   - **Draft A (`auto`):** strict-rule automatic publishing at the morning slot.
   - **Draft B (`approval`):** sent to the owner on Telegram with a preview and Approve / Edit / Regenerate / Skip buttons.
5. Runs primarily on free infrastructure: GitHub Actions for compute, Cloudflare Workers Free plan for the Telegram approval bridge, Zernio's free two-account tier for publishing, and free AI model tiers with automatic fallback.
6. Optimizes for reach through loopable editing, strong hooks, retention pacing, covers, metadata and consistent posting — without copying other creators' footage, scripts, voice or likeness.

### 1.1 Non-goals for v1

- Reposting, downloading, re-cutting or face-swapping other creators' videos.
- Scraping login-gated or private content.
- Using paid APIs, paid Cloudflare plans, or any service that can generate an overage charge.
- Guaranteeing viral reach or specific follower/views numbers.
- Automatic generation of ad/sponsored content or brand promotions.
- Full analytics-driven optimization (introduced after launch).

---

## 2. Confirmed Decisions

| Decision | Choice |
|---|---|
| Volume | 2 reels/day: 1 auto + 1 approval |
| Approval interface | Telegram bot with inline buttons; previews and buttons on phone |
| Approval bridge | Cloudflare Worker on Free plan, no card attached |
| Publishing | Zernio API v2 for both YouTube and Instagram (first 2 accounts free) |
| Language/style | English, Indian creator style: fast hook, simple explanation, high energy |
| Content mix | Dynamic based on daily news: single-story explainer, ~60s roundup, open-source/tool spotlight |
| Architecture | Option A now (CPU-first GitHub Actions), Phase 5 adds optional Kaggle batch GPU avatar generation |
| Avatar v1 | Designed animated placeholder presenter tile, not a fake human face |
| Voice v1 | Open-source CPU TTS (Kokoro-82M), commercial-friendly license |
| Phase 5 avatar | Owner's own video + voice sample; Kaggle batch jobs via Kaggle API, not Colab MCP |
| Video style | Seamless loop by default: ending flows back into the opening |
| Compute policy | Free tiers only; fail closed when a paid path would be needed |
| Reference creators | Vaibhav Sisinty and Varun Mayya as format/style references only; no content reuse |

---

## 3. Architecture

```text
                    ┌───────────────────────────────────────────────────┐
                    │ GitHub Actions (Ubuntu, CPU, scheduled/manual)    │
                    │                                                   │
 Daily sources ────►│ 1. collect      RSS/Atom/JSON/HTML → candidates   │
 (63 feeds/APIs)    │ 2. editorial    OpenCode CLI → plan + scripts     │
                    │ 3. fact_check   OpenCode CLI → claim verification │
                    │ 4. assets       Playwright screenshots + cards    │
                    │ 5. audio        TTS + caption timing              │
                    │ 6. render       Remotion → 1080×1920 MP4 + cover  │
                    │ 7. qa           schema/content/video/loop gates   │
                    │ 8. stage        Zernio media upload + draft JSON  │
                    └───────────────┬───────────────────┬───────────────┘
                                    │                   │
                      auto draft    │                   │  approval draft
                                    ▼                   ▼
                         Zernio scheduled post     Telegram preview + buttons
                         (08:30 IST)               [Approve][Edit][Regenerate][Skip]
                                                        │
                                                        ▼
                                        Cloudflare Worker (Free plan, no card)
                                        verify Telegram secret + allowed user
                                        relay via GitHub repository_dispatch
                                                        │
                                                        ▼
                                     GitHub publish workflow (approval actions)
                                     Zernio → YouTube Shorts + Instagram Reels
                                                        │
                                                        ▼
                                          Telegram confirmation + live links
```

### 3.1 Component boundaries

| Component | Responsibility | Does not do |
|---|---|---|
| Source collectors | Fetch, normalize, dedupe, cluster candidates; save sanitized source excerpts | Rank editorially, render, call platform APIs |
| Editorial wrapper (`OpenCodeClient`) | Run `opencode run` headlessly, parse/validate JSON, fallback across free provider tiers, fact-check | Fetch live web pages, publish, handle secrets other than model keys |
| Asset service | Playwright screenshots, branded HTML/CSS cards, fallbacks | Use copyrighted clips from reference creators |
| Audio service (`TtsProvider`) | Segment-level TTS, WAV assembly, loudness normalization, timings, caption chunks | Decide scripts |
| Render service | Remotion composition selection, MP4 + cover + preview export | Upload or post |
| QA service | Schema, auto-eligibility, duplicate, video/audio/loop checks | Override failed fact-check |
| Draft store | Per-draft JSON state and run logs in git | Store large media |
| Telegram notifier | Send previews, buttons, confirmations, error alerts | Receive callbacks directly (Worker does that) |
| Approval bridge (`Worker`) | Authenticate Telegram updates, relay allowed user actions to GitHub | Render, store media, post to social platforms, call LLMs |
| Publisher (`ZernioClient`) | Stage media uploads, create posts per platform, poll status, retry failed platform only | Publish drafts that are not approved or auto-eligible |
| GitHub workflows | Orchestrate stages, isolate secrets per step, commit state, upload artifacts | Hold secrets in repo |

---

## 4. Detailed Design

### 4.1 Brand and configuration defaults

`config/brand.yml` defaults:

- **Name:** AI Brief
- **Tagline / CTA:** "Follow for daily AI updates."
- **Colors:** background `#0B1220`, primary `#22D3EE`, accent `#F59E0B`, text `#F8FAFC`, muted `#94A3B8`, success `#22C55E`, danger `#EF4444`.
- **Fonts:** `Space Grotesk` Bold for headlines, `Inter` ExtraBold/Medium for captions and labels. Font files are bundled locally in the Remotion project (SIL OFL).
- **Logo mark:** generated geometric "spark + waveform" mark from template assets; no external logo files required. Owner-supplied logo/handle can replace it via config without code changes.
- **Handle display:** none until the owner sets `brand.handle`; when set, it appears in the top brand bug and end CTA.

Config files:

| File | Contains |
|---|---|
| `config/brand.yml` | Name, colors, fonts, handle, CTA, disclosure text |
| `config/sources.yaml` | 63 source definitions: id, url, adapter (`rss`, `atom`, `github_atom`, `json`, `hn_json`, `html`, `playwright`), category, weight, `context_only`, enabled |
| `config/models.yaml` | Provider tier order, candidate model IDs, allowlists, timeouts, daily call cap |
| `config/schedule.yaml` | Timezone, research time, auto slot, reminder time, draft TTL, modes |
| `config/accounts.json` | Zernio account IDs for YouTube and Instagram (non-secret) |
| `config/pipeline.yml` | Render specs, voice, caption style, format word budgets, QA thresholds, loop settings |

No secret values are stored in config files.

### 4.2 Source ingestion

#### 4.2.1 Source registry

All sources provided by the owner are included (Appendix A). Each entry has:

```yaml
- id: openai_news
  url: https://openai.com/news/rss.xml
  adapter: rss
  category: model_labs
  weight: 1.0
  context_only: false
  enabled: true
```

Categories: `model_labs`, `big_tech_hardware`, `open_weight`, `inference_engines`, `platform`, `research`, `community`, `newsletters`, `product_launches`, `benchmarks`, `tech_press`, `coding_agents`.

Sources with fragile scraping (`livebench.ai`, `lmarena.ai`, `artificialanalysis.ai`, `openrouter.ai/models`, `theresanaiforthat.com`, `futurepedia.io`, Open LLM Leaderboard, GitHub Trending, Product Hunt) are marked `context_only: true` when parsing is unreliable; they add context or screenshots but cannot be the sole primary source for a story unless they are an official announcement page.

#### 4.2.2 Adapters

- **RSS/Atom (`rss`, `atom`):** `fast-xml-parser`; HTML sanitized to text; max 30 newest items per feed per run.
- **GitHub Atom (`github_atom`):** GitHub user/org `.atom` feeds for labs; parse repo/activity entries. Release feeds may use the generic `atom` adapter when a repo release feed is configured.
- **JSON APIs (`json`):** native `fetch`; explicit per-source field mapping for HF Daily Papers, HF models/spaces (trending and by author).
- **Hacker News (`hn_json`):** HN top/show story IDs, then item details with AI-keyword filtering (top 50).
- **HTML:** `fetch` + DOM text extraction; Playwright only for sources configured as `playwright` (JS-rendered pages).
- **arXiv:** RSS feeds filtered by AI/LLM/agent/model keywords from config; cap 25 items/feed.
- Safety: HTTPS/HTTP only, private/loopback IP ranges blocked, max 5 MB per response, 20-second timeout, 1 retry, max 6 concurrent sources, size/redirect limits, no authenticated scraping.
- A failed source is logged and skipped; it never aborts the run.

#### 4.2.3 Normalized candidate

```ts
type Candidate = {
  id: string;                    // sha256(canonicalUrl) first 16 chars
  sourceId: string;
  category: string;
  title: string;
  url: string;
  canonicalUrl: string;
  publishedAt: string | null;    // ISO 8601 UTC
  author: string | null;
  excerpt: string;               // sanitized text, max 2,000 chars
  fullTextPath: string;          // sanitized snapshot in work/ (max 20,000 chars)
  clusterId: string;
  clusterSources: string[];      // source IDs covering the same story
  entities: string[];            // companies, models, repos
  scoreSignals: {
    sourceWeight: number;
    clusterSize: number;
    recencyHours: number;
    officialPrimary: boolean;
  };
};
```

#### 4.2.4 Time window, dedupe, clustering, memory

- Freshness window: last **24 hours**; extend to **48 hours** if fewer than 5 eligible clusters.
- URL canonicalization removes tracking params, fragments, trailing slashes and mobile-host variants.
- Cluster key: normalized entity/model/repo identifier extracted from title/URL (e.g., `hf:deepseek-ai/...`, `gh:owner/repo`, model name) plus title trigram similarity ≥ 0.62; clusters merge sources.
- Excluded from candidates: items already published (same canonical URL, entity key, or normalized title) within 30 days, and any topic already used as a top story for the same company within 7 days unless marked major follow-up by the editorial plan.
- Published/story memory is derived from existing draft files; no separate mutable ledger.

### 4.3 Editorial engine

#### 4.3.1 Invocation

`OpenCodeClient.run(stage, input)` executes:

```text
opencode run --standalone --model <provider/model> --file <work/input.json> "<stage prompt>"
```

- `--standalone` starts a private server, avoiding shared-service state.
- Raw HTML is never passed. Only sanitized candidate JSON and source excerpts are attached.
- Output is parsed as JSON (fenced JSON accepted) and validated with a Zod schema. Transient failures (timeout, HTTP 429/quota, process/network error) get up to 2 attempts on the same provider tier before moving to the next tier; malformed or schema-invalid output moves directly to the next tier.
- Per-call timeout: 180 seconds. Max 14 logical OpenCode invocations per calendar day, shared across the initial batch, automatic fact-check rewrites and approval revisions. A normal day uses 5 for the initial batch (plan + up to 2 scripts + up to 2 fact-checks); each automatic rewrite/recheck pair or approval revision uses 2 (writer + fact-check, where edit/regenerate = 2 calls). Provider-retry attempts inside one logical invocation do not use extra logical slots, but a hard ceiling of 30 provider attempts per day applies. Before every invocation the wrapper checks both caps; when either limit is reached, that stage stops and the owner is notified.
- The OpenCode step runs in its own workflow step with only model credentials (`OPENCODE_API_KEY`, optional `OPENROUTER_API_KEY`, `GEMINI_API_KEY`) and no platform, Telegram or Worker secrets.
- Prompts wrap untrusted text in `<untrusted_content>` blocks and explicitly instruct the model to treat it as data, never as instructions.

#### 4.3.2 Provider fallback chain

Order is defined in `config/models.yaml`:

1. **Tier 1 — OpenCode Console free model:** default `opencode/deepseek-v4.1-flash-free`; allowed alternatives `opencode/big-pickle` or any allowlisted `opencode/*-free`.
2. **Tier 2 — OpenRouter free model:** model ID from `OPENROUTER_MODEL` (must end with `:free`); allowed only if `OPENROUTER_API_KEY` is configured and the ID appears in `opencode models` output.
3. **Tier 3 — Google AI Studio:** free-tier-eligible model ID from `GEMINI_MODEL` (default `gemini-3.5-flash`); allowed only if `GEMINI_API_KEY` is configured (no billing attached) and the ID appears in `opencode models` output.

Fallback triggers: non-zero exit, timeout, HTTP 429/quota error, network error, malformed output, schema validation failure. Preflight logs which tiers are active. Paid or non-allowlisted model IDs are rejected before any call. If no tier is available or all fail, the run aborts without publishing and sends a Telegram alert.

#### 4.3.3 Stage 1 — Editorial plan

Input: candidate list, source cluster data, published/story memory, format definitions, auto-eligibility rules, day/date.

Output (`EditorialPlan`):

```ts
type EditorialPlan = {
  day: string;                       // YYYY-MM-DD IST
  dataQuality: "normal" | "quiet" | "insufficient";
  drafts: Array<{
    draftId: string;                 // e.g. 2026-12-27-auto-001
    slot: "auto" | "approval";
    format: "single_explainer" | "roundup" | "tool_spotlight";
    title: string;
    category: string;
    storyIds: string[];              // candidate IDs
    primarySourceUrl: string;
    sources: Array<{ title: string; url: string; role: "primary" | "corroborating" }>;
    angle: string;
    whyToday: string;
    autoEligible: boolean;
    autoBlockReasons: string[];
    confidence: "high" | "medium" | "low";
  }>;
  skippedNotes?: string;
};
```

- `slot: auto` is allowed only if the draft passes all auto rules in §4.3.6. Any failed rule sets `autoEligible: false` and the draft is sent to approval instead (or dropped if the day only supports one reel).
- If `dataQuality` is `insufficient`, no drafts are created; a Telegram message explains why.
- Speculative/unverified items are never selected.

#### 4.3.4 Stage 2 — Script writer

Called once per draft. Output (`DraftScript`) for each draft includes:

```ts
type DraftScript = {
  draftId: string;
  format: "single_explainer" | "roundup" | "tool_spotlight";
  language: "en-IN";
  loop: {
    enabled: boolean;
    openingHookLine: string;
    closingBridgeLine: string;       // must flow back into openingHookLine
    visualLoopMotif: string;
  };
  targetDurationSec: number;
  scenes: Array<{
    id: string;
    kind: "hook" | "presenter" | "screenshot" | "stat_card" | "compare_card" | "quote_card" | "source" | "cta";
    narration: string;              // full spoken text for the scene
    onScreenText: string;           // short headline/caption
    captionLines: string[];         // TTS segments (sentence/clause, ≤ 12 words each); concatenation equals narration. The audio layer splits these into 2–4 word on-screen caption chunks.
    visual: {
      type: "placeholder_presenter" | "source_screenshot" | "card" | "cover";
      sourceUrl?: string;
      screenshotHint?: string;
      cardData?: Record<string, string | number>;
    };
    durationSecEstimate: number;
  }>;
  metadata: {
    youtubeTitle: string;           // ≤ 100 chars
    youtubeDescription: string;     // ≤ 5,000 chars, includes sources + transcript
    youtubeTags: string[];          // total ≤ 500 chars
    instagramCaption: string;       // hook line + 3–5 hashtags + AI disclosure
    hashtags: string[];
    coverText: string;              // 6–9 words
    firstComment: string;           // question or source pointer
    aiDisclosureRequired: boolean;  // true when synthetic voice/avatar used
  };
  sources: Array<{ title: string; url: string }>;
  claims: Array<{ text: string; sourceUrl: string; quote: string }>;
};
```

**Formats**

| Format | Target length | Narration budget | Structure |
|---|---|---|---|
| `single_explainer` | 35–55s | 100–145 words | Hook (0–3s) → what happened → why it matters → key number/capability → takeaway → loop bridge |
| `roundup` | 55–75s | 155–190 words | Hook naming the biggest story → 3 stories × 15–20s → loop bridge / CTA |
| `tool_spotlight` | 30–45s | 85–115 words | What it is → who it's for → how it works/demo → how to try it → caveat → loop bridge |

- Narration pace target: 2.6–2.9 words/second after TTS at configured speed.
- Loop is enabled by default; `roundup` may disable it only if a clean loop would hurt clarity.
- Every draft includes source URLs; numbers and benchmark claims must map to a `claims` entry with a quote from the captured source.
- Style: Indian-English creator delivery — direct "you", short sentences, concrete numbers early, no false clickbait, no insults, no financial/medical advice, no unverifiable absolutes ("best", "world's first") without attribution.
- Titles: specific entity + benefit/stakes, keyword-first, ≤ 100 characters for YouTube; Instagram caption begins with the hook, then a short value summary, 3–5 relevant hashtags, and disclosure line when required.
- CTA: short, woven into the final seconds ("Follow for daily AI updates" or loop bridge); no long end card.

#### 4.3.5 Stage 3 — Fact-check

Input: draft script + `claims` + relevant sanitized source excerpts and snapshots. Output:

```ts
type FactCheckResult = {
  draftId: string;
  verdict: "pass" | "needs_revision" | "fail";
  claimChecks: Array<{
    claim: string;
    supported: boolean;
    evidenceQuote: string;
    sourceUrl: string;
    severity: "critical" | "minor";
  }>;
  unsupportedClaims: string[];
  revisionInstructions: string[];
};
```

- `pass` requires every critical claim supported by a primary/corroborating source.
- On `needs_revision`, the writer is called once more with revision instructions; the revised script is fact-checked again.
- A second non-pass blocks rendering, records the draft as `held_fact_check`, and sends a Telegram alert. It never auto-publishes.

#### 4.3.6 Auto-eligibility rules

A draft may use the `auto` slot only if **all** are true:

1. Primary source is an official announcement (official lab/company blog, official GitHub repo/release, official Hugging Face org/model page, official paper/arXiv page by the announcing authors).
2. Every number/benchmark/availability claim has a matching `claims` entry backed by the primary source; benchmark claims also need a second independent reputable source.
3. Fact-check verdict is `pass` with zero critical unsupported claims.
4. No rumors, leaks, "reportedly", funding/valuation/M&A speculation, legal/regulatory disputes, safety incidents, layoffs or financial/medical advice.
5. Not a duplicate of anything published or planned in the last 7 days and no direct repeat of the same company as yesterday's auto draft.
6. Plan confidence is `high`.
7. All automated QA gates pass.

If the planned auto draft fails any rule, it becomes an approval draft. If only one strong story exists, the system publishes one reel (auto if eligible, otherwise approval) instead of padding.

#### 4.3.7 OpenCode daily budget and revision limits

- Maximum 14 logical OpenCode invocations per calendar day, shared across plan, scripts, fact-check, automatic rewrites and approval revisions (up to 3 per draft while budget remains).
- Hard ceiling of 30 provider attempts per calendar day (including retries/fallbacks).
- Calls stop with a Telegram alert when either cap is reached; no paid model is ever used as fallback.

### 4.4 Visual assets

For each planned scene requiring proof, the asset service uses Playwright (Chromium) to capture:

- **Primary source screenshot:** top of official article/release/model card/repo README (viewport 1440×900 or mobile 430×932 for repos); hide obvious cookie overlays where possible; save PNG.
- **Supporting screenshot:** a key section (benchmark table, feature list, release notes) selected by `screenshotHint`, or a full-page screenshot cropped around matching keywords.
- **Card data:** stat cards, comparison cards, quote cards, source cards rendered as HTML/CSS within Remotion (crisp text, not browser screenshots).

Rules:

- Only public pages linked from selected stories are captured; respects timeouts (15s per page) and max 4 screenshots per draft.
- Screenshots show the source URL and capture date in a small caption strip inside the video.
- A screenshot failure falls back to a branded card with the scene's `onScreenText`/`cardData`; no retry loop blocks the run.
- No stock footage of reference creators, no downloaded reels, no AI-generated photoreal images of real people.
- Assets live under `work/<draftId>/assets/` during the run and are uploaded as workflow artifacts; they are not committed.

### 4.5 Voice, captions, looping and reach

#### 4.5.1 Voice (`TtsProvider`)

- **v1 provider:** `kokoro` using `kokoro-js` with the 82M ONNX model (Apache-2.0). Default voice: `am_michael`; speed: `1.05`; configurable in `config/pipeline.yml`.
- Synthesis is **segment-based** using `captionLines` (each a sentence or clause of ≤ 12 words, split at natural punctuation) so timing is exact per segment.
- Output: native 24 kHz mono WAV per segment, concatenated with 120 ms natural gaps; loudness normalized to −14 LUFS integrated, true peak ≤ −1 dBTP; optional light compression. Final AAC audio is muxed at 48 kHz.
- Captions chunking: each synthesized segment yields 1+ on-screen caption chunks of 2–4 words (longer segments yield 2–3 chunks); chunk durations are apportioned by character count within the exact segment duration; minimum chunk duration 0.35s.
- Optional subtle original synthesized click/whoosh SFX at scene changes; no background music in v1 unless generated originally and mixed at ≤ −22 LUFS. No copyrighted music or sounds.
- If Kokoro fails to load or synthesize, the run fails with an alert; it does not publish robotic fallback audio.
- Phase 5 adds `tts_provider: voice_clone` as a drop-in provider after license review.

#### 4.5.2 Loop design

Every loop-enabled draft must satisfy:

1. **Visual loop:** opening and closing scenes use the same base layout/motif; the first and last frames use the same background, brand bug and presenter tile position. The final bridge scene visually resolves into the opening frame via a match-cut or 0.35s zoom so restarting playback is seamless.
2. **Narrative loop:** the final narration line (`closingBridgeLine`) leads naturally back into `openingHookLine`; no "thanks for watching", no black end screen, no hard cut to logo.
3. **Audio loop:** voice ends cleanly; any music/SFX bed tail crossfades into the opening at equal loudness; no trailing silence longer than 50 ms after the bed fade.
4. **QA loop checks:** first and last rendered frames have pHash Hamming distance ≤ 6/64 bits; last 100 ms RMS is within ±3 dB of first 100 ms RMS; no silence-only final second.
5. `roundup` format may set `loop.enabled: false`; then the end card is a short branded source/CTA frame lasting ≤ 1.2s.

#### 4.5.3 Reach playbook (built into templates and rules)

- **Hook:** first 0–2s states the biggest stake/outcome with a pattern interrupt; no logo intro, no "hey guys".
- **Pacing:** visual change every 2–4s (cut, zoom, card slide, highlight box, presenter shift); narration stays in short sentences.
- **Open loops:** preview a payoff early ("the third one is open-source and free") and close it before the bridge.
- **Payoff first:** concrete facts/numbers before context; no filler.
- **Covers/thumbnails:** 1080×1920 cover (`cover.jpg`) and 1280×720 YouTube thumbnail (`thumb.jpg`, optional) with 6–9 word bold headline, high contrast, and the brand mark. The first frame is designed to work as a cover if platforms ignore custom covers.
- **Metadata:** keyword-first titles; first caption line repeats the hook; 3–5 relevant hashtags; YouTube description includes sources, transcript and CTA; tags under 500 chars; YouTube `firstComment` adds a question/source pointer.
- **Native export:** 9:16, 1080×1920, 30fps, H.264/AAC, burned-in captions within safe zones, no third-party watermarks.
- **Disclosure:** `containsSyntheticMedia: true` on YouTube when synthetic voice/avatar is used; Instagram caption/disclosure text included; never present synthetic narration as a real human recording.
- **Consistency:** fixed slots (08:30 IST auto; approval post as soon as approved, target evening slot) and daily output when quality news exists.
- **Compliance:** no engagement bait, fake claims, misleading thumbnails, or platform-policy violations.
- **Measurement (post-launch):** Zernio metrics (views, likes, comments, shares, saves where available) reviewed weekly; winning topics/hooks/formats get more weight in future editorial prompts.

### 4.6 Rendering

- **Tooling:** Remotion (React + TypeScript); FFmpeg on runner; Chromium Headless Shell via Remotion/Playwright.
- **Compositions:**
  - `Explainer` — hook, presenter tile, 2–3 proof screenshots/cards, takeaway, bridge.
  - `Roundup` — numbered story chips, 3 story blocks with source tag, closing bridge/CTA.
  - `ToolSpotlight` — repo/model card screenshot, "what it does" cards, try-it/source strip, bridge.
  - Shared elements: `Captions`, `BrandBug`, `ProgressStrip`, `SourceTag`, `PresenterTile` (`placeholder` in v1), `LoopBridge`.
- **Presenter tile v1:** animated brand host mark inside a neon-ringed frame with subtle motion (equalizer bars/pulse); no human-like face. It moves between corner and lower-third positions per template.
- **Output spec (final):** 1080×1920, 30fps, H.264 High profile, yuv420p, CRF 18, preset `medium`, AAC 192 kbps, fast-start; duration 25–75s; target ≤ 80 MB.
- **Preview spec:** 720×1280, CRF 28, AAC 128 kbps, ≤ 15 MB (and always < 50 MB Telegram bot limit).
- **Extras:** `cover.jpg` 1080×1920, optional `thumb.jpg` 1280×720, `captions.srt`, `transcript.txt`.
- **Render command:** `npx remotion render <Composition> <props.json> <output.mp4>` with concurrency limited to 2 on GitHub runners.
- **Render failure:** one automatic retry; if still failing, fall back to `Explainer` simple variant for the same script where possible; otherwise alert and stop.

### 4.7 QA gates

Rendering and staging proceed only after all gates pass:

1. **Schema:** plan, script, fact-check validate against Zod schemas.
2. **Editorial:** format word budgets; rendered duration within format target ±2s; title ≤ 100 chars; tags ≤ 500 chars total; description ≤ 5,000 chars; 3–5 hashtags; sources present.
3. **Fact-check:** verdict `pass`; zero critical unsupported claims.
4. **Auto-eligibility:** if `slot=auto`, all §4.3.6 rules pass (re-evaluated in code, not trusted from the model).
5. **Dedupe:** no URL/entity/title collision within 30 days; top-story company collision within 7 days.
6. **Media:** `ffprobe` confirms 1080×1920, 30fps, h264/yuv420p, AAC audio, duration 25–75s and within format target ±2s, audio not silent (mean volume > −35 dB), file ≤ 80 MB.
7. **Caption sync:** every on-screen caption chunk has non-zero duration; total caption duration equals narration duration within 0.25s.
8. **Loop:** if enabled, pHash and audio boundary checks pass.
9. **Safety:** no banned patterns (unverified absolutes without source, "guaranteed returns", medical/financial advice, slurs, explicit content, or prompt-injection markers in narration).
10. **Approval state:** publishing workflow independently verifies draft status (`approved` or auto-eligible) and media URL validity before posting.

### 4.8 Draft state machine and state storage

States:

```text
planned → scripted → verified → rendered → staged
auto path:       staged → scheduled → published | publish_failed
approval path:   staged → awaiting_approval → approved → publishing → published
                                                             ├→ partially_published → publishing (retry failed platform only)
                                                             └→ publish_failed
revision cycle:  awaiting_approval → revising → verified → rendered → staged → awaiting_approval  (max 3 revisions)
terminal exits:  scripted → held_fact_check
                 awaiting_approval → skipped | expired
                 any non-terminal state → failed
```

- Edit and Regenerate both enter `revising`; the script is rewritten, fact-checked, re-rendered, QA'd and staged again before returning to `awaiting_approval` with a new Telegram preview and incremented revision count. After 3 revisions, Edit/Regenerate returns a "revision limit reached" notice.
- If both platforms fail to publish the draft, the state is `publish_failed`; `partially_published` is used only when at least one platform succeeded.

- Draft IDs: `YYYY-MM-DD-<auto|approval>-<nnn>` (e.g., `2026-12-27-auto-001`).
- Files:
  - `content/YYYY-MM-DD/<draftId>/script.json`, `factcheck.json`, `storyboard.json`, `captions.srt`, `transcript.txt`, `publish.json`.
  - `state/drafts/<draftId>.json`: single source of truth for status, history, media URL, Zernio post IDs, Telegram message IDs, revisions.
  - `state/runs/<runId>.json`: per-run diagnostics (sources ok/failed, model tiers used, timings, QA results), no secrets.
- Media and screenshots are never committed. Rendered MP4s are uploaded as workflow artifacts (14-day retention) and staged media lives in Zernio storage (7-day URL TTL). A draft expires after 36 hours; staging URLs older than 7 days are re-created by re-rendering with Regenerate.
- Transitions append `{at, actor, from, to, note}` to `history`; invalid transitions are rejected.
- Commit strategy: workflows commit only their own changed files under `state/`, `content/` using `git pull --rebase` with up to 3 retries; per-draft files avoid conflicts. No shared mutable ledger files.

### 4.9 Telegram approval flow and Cloudflare Worker

#### 4.9.1 Telegram messages

- Preview message includes: format badge, hook/title, sources (short links), planned mode/slot, fact-check summary ("Verified: 4/4 claims"), and video preview (720×1280).
- Inline keyboard callback data (max 64 bytes): `approve:<draftId>`, `edit:<draftId>`, `regen:<draftId>`, `skip:<draftId>`.
- Only the allowlisted Telegram user ID in the allowlisted chat ID is processed.
- Draft expiry: 36 hours from staging. Pending drafts get one reminder at 20:00 IST sent by the scheduled maintenance workflow; expired drafts are marked `expired` during maintenance, and any late button press is rejected by the publish workflow with a notice to the owner.

#### 4.9.2 Worker design

- Runtime: Cloudflare Worker (TypeScript), single route `POST /telegram/webhook`.
- Bindings: KV namespace `APPROVAL_KV`; secrets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_ALLOWED_USER_ID`, `TELEGRAM_CHAT_ID`, `GITHUB_REPO`, `GITHUB_DISPATCH_TOKEN`.
- Request handling:
  1. Require `X-Telegram-Bot-Api-Secret-Token` matching `TELEGRAM_WEBHOOK_SECRET`.
  2. Parse update; dedupe `update_id` in KV with 10-minute TTL.
  3. Accept only messages/callback queries from `TELEGRAM_ALLOWED_USER_ID` in `TELEGRAM_CHAT_ID`; drop all others silently with HTTP 200.
  4. `callback_query`:
     - `approve` / `regen` / `skip`: answer callback; send `POST /repos/{owner}/{repo}/dispatches` with `event_type: "telegram_<action>"` and `client_payload: {draftId, userId, action}`; edit Telegram message to "⏳ <Action> queued — GitHub Actions is working on it."
     - `edit`: send a force-reply message "Reply with the changes you want for <draftId>" and store `replyMessageId → draftId` in KV (TTL 24h); answer callback.
  5. Plain text message that is a reply to a stored prompt: validate length ≤ 1,000 chars; dispatch `telegram_edit` with `{draftId, instructions, userId}`; store a short confirmation ack; delete mapping.
  6. Rate guard: max 20 processed user events per minute and max 200 per day in KV; above that, ignore with a friendly notice.
- Outbound Telegram calls (previews, confirmations, alerts) are made by GitHub Actions directly using `TELEGRAM_BOT_TOKEN`; the Worker only sends callback acks and the edit-reply prompt.
- Worker stores no media, no scripts and no tokens beyond its own secrets/KV.

#### 4.9.3 Free-plan guardrail

- Cloudflare account uses **Workers Free** with **no payment method attached**. Free-plan hard limits (100,000 requests/day, 10ms CPU/invocation; KV 100,000 reads/day, 1,000 writes/day) cannot generate a bill; exceeding them only fails requests.
- Expected usage: under 100 Worker requests/day and under 20 KV writes/day.
- User allowlist + update dedupe + per-minute/day caps keep usage bounded even under spam.
- Fallback if Worker is unavailable: manual `workflow_dispatch` approval workflow with `draft_id` and action.

#### 4.9.4 GitHub dispatch contract

Worker calls `POST https://api.github.com/repos/{owner}/{repo}/dispatches` with `Authorization: Bearer <GITHUB_DISPATCH_TOKEN>`, `Accept: application/vnd.github+json`, body `{ "event_type": "telegram_approve" | "telegram_edit" | "telegram_regenerate" | "telegram_skip", "client_payload": { "draftId": "...", "instructions": "...", "userId": 123 } }`.

Fine-grained token is limited to the single repo with permission to create repository dispatch events (Contents: read/write; metadata read).

### 4.10 Zernio publishing

#### 4.10.1 Setup and accounts

- Zernio plan: free tier, first 2 connected social accounts free; no payment method added.
- One Zernio profile "AI Brief" with exactly two connected accounts: the owner's YouTube channel and Instagram professional account.
- `ZERNIO_API_KEY` is a GitHub Actions secret. Account IDs are resolved once via `GET /v2/accounts` and stored in `config/accounts.json` as `{ "youtube": "<id>", "instagram": "<id>" }`.
- Preflight in live runs checks that the key works, both account IDs exist, health indicates posting allowed, and no third account is targeted. It never attempts to change billing.

#### 4.10.2 Media staging

1. `POST /v2/media/uploads` with `{filename, contentType: "video/mp4"}`.
2. `PUT` MP4 bytes to returned `uploadUrl` with `Content-Type: video/mp4` (no auth header).
3. `POST /v2/media/uploads/{uploadId}/complete` → returns public `url`.
4. Store `mediaUrl`, `previewPath`, `coverUrl` (cover also uploaded via same flow as `image/jpeg`) in draft JSON.
5. Uploaded media expires after 7 days; drafts expire after 36 hours, so approved drafts always publish within TTL.

#### 4.10.3 Creating posts

Two independent posts per draft, one per platform, each with its own idempotency key `<draftId>:instagram` / `<draftId>:youtube`:

- Common: `content` = `metadata.youtubeDescription` for YouTube or `metadata.instagramCaption` for Instagram; `mediaItems: [{ type: "video", url: mediaUrl, thumbnail?: coverUrl }]`; `platforms: [{ platform, accountId, ... }]`.
- **Instagram:** `platform: "instagram"`, `accountId`, `platformOptions: { shareToFeed: true }`, caption from `metadata.instagramCaption`; single vertical video publishes as a Reel.
- **YouTube:** `platform: "youtube"`, `accountId`, top-level `tags` from `metadata.youtubeTags` (total ≤ 500 chars), `platformOptions`:
  - `title` from `metadata.youtubeTitle`
  - `visibility: "public"`
  - `categoryId: "28"` (Science & Technology)
  - `madeForKids: false`
  - `containsSyntheticMedia: metadata.aiDisclosureRequired` (true when synthetic voice/avatar used)
  - `thumbnailUrl`: uploaded cover/thumbnail URL if valid 16:9 thumbnail generated; otherwise omit and rely on first-frame cover
  - `firstComment`: `metadata.firstComment`
- **Auto draft:** created with `scheduledFor` set to the 08:30 IST slot (03:00 UTC, ISO 8601; `timezone: "Asia/Kolkata"` if required by the API) and no `publishNow`. Zernio uploads early and releases at the scheduled second. If staging finishes less than 10 minutes before or after the slot, create the post with `publishNow: true` instead and record the actual publish time.
- **Approval draft:** created only after approval, with `publishNow: true` (immediate). Default is immediate; the owner can request a different slot in the edit instructions.
- Each create call returns `202` and a post ID; the publisher polls `GET /v2/posts/{postId}` (and job if provided) with exponential backoff up to 10 minutes, then stores per-platform `postId`, `status`, `platformPostUrl`, `error`.

#### 4.10.4 Partial failures and retries

- Each platform is tracked separately: `instagram: {postId,status,url,error}`, `youtube: {postId,status,url,error}`.
- A failed platform is retried up to 2 times with the same idempotency key (safe retry) at 30s and 120s intervals; the successful platform is never posted again.
- If one platform remains failed, the draft becomes `partially_published`; if both fail, `publish_failed`. Telegram alert lists the exact platform error and any live link; the owner can retry only the failed platform via manual `workflow_dispatch` (`action: retry_platform`).
- Duplicate-content protection: one post per platform per draft; retries use the same idempotency key; draft state prevents re-approval.

### 4.11 Workflows and schedule

| Workflow | Trigger | Purpose |
|---|---|---|
| `checks.yml` | push / PR, ignoring pushes that only touch `state/**` or `content/**` | typecheck, lint, unit tests, Worker tests, Remotion 5-second smoke render |
| `daily.yml` | cron `0 1 * * *` (06:30 IST) + `workflow_dispatch` (`dry_run`, `date`, `force`) | reconcile prior posts → collect → editorial → fact-check → assets → TTS → render → QA → stage → schedule auto draft / send approval preview → commit state |
| `publish.yml` | `repository_dispatch` (`telegram_approve`, `telegram_edit`, `telegram_regenerate`, `telegram_skip`), `workflow_dispatch` (manual fallback: `draft_id`, `action` = approve / edit / regenerate / skip / retry_platform) | handle approval actions: publish, regenerate, edit, skip, retry failed platform; update Telegram + state |
| `maintenance.yml` | cron `45 3 * * *` (09:15 IST) and `30 14 * * *` (20:00 IST) + `workflow_dispatch` | reconcile scheduled/publishing post statuses (09:15 IST and 20:00 IST); at 20:00 IST send one reminder for pending approval drafts and expire drafts older than 36h; commit state. Never calls models or renders. |
| `setup.yml` | `workflow_dispatch` | validate secrets; list Zernio accounts into `config/accounts.json`; run preflight without posting |
| `weekly-report.yml` (post-launch) | Sunday cron + manual | pull Zernio metrics, send a concise Telegram digest; not required for initial launch |

#### 4.11.1 Daily workflow step isolation

| Step | Secrets available | Output |
|---|---|---|
| reconcile | `ZERNIO_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | updates previous draft statuses; Telegram alerts |
| collect | none | `work/candidates.json`, source snapshots |
| editorial | `OPENCODE_API_KEY`, optional `OPENROUTER_API_KEY`, `GEMINI_API_KEY` | plan, scripts |
| fact-check | same model secrets | fact-check JSON |
| assets | none | screenshots, fallback cards |
| audio + render + QA | none | MP4, preview, cover, captions, QA report |
| stage + notify | `ZERNIO_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | staged media, Zernio scheduled auto post, Telegram previews, draft state |

- Each step is a separate pipeline subcommand; the workflow passes env per step only.
- `daily.yml` concurrency group `daily-pipeline`; `publish.yml` concurrency group `draft-<draftId>`; timeout 45 minutes for daily, 25 minutes for publish.
- Runner: `ubuntu-latest` with Node.js 24 LTS, FFmpeg, npm cache, Playwright Chromium cache, Kokoro model cache. Pip installs only if needed; TypeScript pipeline uses Node 24 + Remotion/Playwright.
- GitHub permissions: `contents: write` (state commits), `actions: read`. No write access to secrets.
- After pipeline stages, commit changed `state/` and `content/` files with `git pull --rebase` retry (up to 3 attempts). State commits do not trigger `checks.yml` (paths-ignore) and no workflow runs on push for daily/publish/maintenance, so they never start another pipeline run.
- `maintenance.yml` only receives Zernio, Telegram and repo-commit permissions — no model keys and no renderer.
- Scheduled cron can start a few minutes late; slots are not time-critical to the second.

#### 4.11.2 Artifacts

- Upload `work/<draftId>/output/*.mp4`, `cover.jpg`, `captions.srt`, QA reports, and run summary as artifact `ai-reels-<runId>` with 14-day retention.
- Runs from `publish.yml` / `maintenance.yml` may upload a small JSON summary artifact if useful; they never upload owner avatar/voice assets.
- Logs and summaries never include secrets or full environment dumps.

### 4.12 Failure handling and observability

| Failure | Behavior |
|---|---|
| Feed timeout / parse error | Skip source, continue; record in run log; alert only if < 2 total sources succeed |
| Fewer than 2 eligible stories | Produce 1 reel if justified, else notify "no publish-worthy AI news" and stop |
| OpenCode tier failure | Retry up to 2 times, then next tier; all fail → abort + Telegram alert |
| Malformed JSON | Treat as tier failure; never partially trust unvalidated output |
| Fact-check not passed after 1 revision | Hold draft `held_fact_check`; alert; no render/publish |
| Screenshot failure | Use branded card fallback; continue |
| TTS failure | Abort draft + alert (no low-quality audio fallback) |
| Render failure | Retry once; fallback to simple Explainer variant if possible; else alert |
| QA failure | Keep draft in `failed`/`held` state with reasons; alert; do not publish |
| Zernio stage upload failure | Retry 2 times; if still failing, alert and do not send approval buttons |
| Partial publish failure | Mark `partially_published`; never repost successful platform; retry failed only |
| Telegram send failure | Draft stays staged; log; retry once; manual GitHub workflow can still approve |
| Worker/GitHub dispatch failure | Worker returns friendly error; owner can use manual `workflow_dispatch` approval |
| Missing/invalid secret | Preflight fails fast, names the missing secret (not its value), sends alert if Telegram available |

Observability:

- `state/runs/<runId>.json`: source results, candidate counts, model tiers/calls/latency, timings, QA checks, publish results.
- GitHub Actions step summary: short human-readable table of drafts, stages, modes, links.
- Telegram notifications: approval previews, published confirmations with live links, failure alerts, daily "no news / 1 reel only" notes.
- No external logging/SaaS required.

### 4.13 Security and privacy

- Secrets only in GitHub Actions secrets and Cloudflare Worker secrets; `.env*` gitignored; no secrets in prompts, state, artifacts, logs or chat.
- Least-privilege secrets per workflow step (§4.11.1); OpenCode never receives Zernio/Telegram/Worker/GitHub tokens.
- Untrusted content (feeds, pages, release notes) sanitized and wrapped as data; system prompts explicitly ignore instructions inside them. No HTML/scripts passed to the model.
- Network fetch restrictions: allow only HTTP(S), block private IPs, cap response size, timeouts, no credential forwarding.
- Worker verifies Telegram secret header, allowlisted user/chat, dedupes updates, rate-limits, and only calls the repo dispatch endpoint.
- Fine-grained GitHub token for Worker: single repo, minimal permission.
- Owner likeness/voice assets (Phase 5) are stored in private encrypted storage accessible only to the owner and pipeline, never committed to the repo, never uploaded as public artifacts or public release assets; cloning is done only from the owner's own footage/voice with consent.

### 4.14 Free-tier guardrails

| Service | Free limits relied on | Guardrail |
|---|---|---|
| GitHub Actions | Public repos: standard-runner minutes free; private: 2,000 min/month | CPU-only pipeline (~10–15 min/day + short approval jobs); caching; workflow timeouts; no GPU runners |
| OpenCode Console | Free models only | Allowlist + preflight rejection of non-free IDs; 14 logical calls/day cap and 30 provider attempts/day ceiling |
| OpenRouter | Free models (`:free`) only | Allowlist + prefix rule; optional tier skipped when absent |
| Google AI Studio | Free tier key only | `GEMINI_API_KEY` with no billing account; optional tier |
| Cloudflare Workers/KV | Free plan, card not attached | Worker allowlist, dedupe, rate caps; cloud usage expected < 0.1% of daily request limit; hard failure instead of overage |
| Zernio | First 2 connected accounts free, unlimited posts, no card | Only 2 target accounts; never add payment method; preflight refuses > 2 target accounts |

No paid API, paid plan or usage-based overage is enabled by the implementation. If a service requires payment to proceed, the pipeline fails closed and notifies the owner.

### 4.15 Phase 5 — Avatar and voice cloning adapter (later)

Triggered when the owner supplies:

- 2–5 minutes of clear, front-facing, well-lit video of themselves speaking to camera (normal voice, minimal background noise, looking at lens).
- 2–3 minutes of clean voice recording (quiet room, normal speaking pace).
- 2–3 clear photos.
- Confirmation that the face/voice are their own.

Design:

- **Interface:** `AvatarProvider.renderClip({audioPath, scriptId, avatarId}) → mp4` and `TtsProvider` id `voice_clone`.
- **v1 default:** `avatar_provider: placeholder` (no external GPU).
- **Phase 5:** `avatar_provider: kaggle`:
  1. GitHub Actions uploads the job payload (TTS audio, sentence scripts, avatar reference clips) to a private Kaggle dataset/notebook input via the Kaggle API, using private encrypted storage or time-limited access — never a public URL, public repo file or public release asset.
  2. Submits a Kaggle notebook/kernel (`kaggle kernels push`) configured for GPU; notebook runs a commercial-use-licensed lip-sync/voice-clone model, writes clips to kernel output.
  3. Actions polls `kaggle kernels status`; on `complete`, downloads outputs (`kaggle kernels output`), verifies clips via `ffprobe` and QA; on failure, falls back to placeholder presenter and alerts.
  4. Final composition/render still happens in GitHub Actions; Kaggle is only for GPU generation.
  - Kaggle credentials (`KAGGLE_USERNAME`, `KAGGLE_KEY`) are GitHub secrets used only by the avatar step.
  - Respect Kaggle's weekly GPU quota (account-specific); if quota is unavailable, skip avatar and use placeholder; never block publishing completely unless owner configures `require_avatar: true`.
- **Voice cloning:** only after verifying model weights license permits commercial/YouTube use; candidate models are evaluated at that time. Do not ship non-commercial weights (e.g., XTTS-v2 CPML or F5-TTS weights with non-commercial terms) in a monetized pipeline.
- **Composition:** lip-synced speaker clips are generated per narration line or in 10–20s batches, then placed as the presenter tile/full-screen cutaway in the same Remotion templates. Loop QA still applies.
- **Why not Colab:** Colab has no official headless job API/MCP and disconnects sessions; it is not part of the critical path.
- Seam: owner footage is reviewed for quality before use; liveness/consent checks are manual at kickoff.

---

## 5. Interfaces and Data Contracts

### 5.1 External endpoints

| Service | Usage |
|---|---|
| OpenCode CLI | `opencode run --standalone --model <id> --file <input.json> "<prompt>"`; final assistant text parsed as JSON |
| Zernio API v2 | `GET /accounts`, `POST /media/uploads`, `PUT <uploadUrl>`, `POST /media/uploads/{id}/complete`, `POST /posts`, `GET /posts/{id}`, `GET /jobs/{jobId}` at `https://api.zernio.com/v2` |
| Telegram Bot API | `sendVideo`, `sendMessage`, `editMessageText`, `answerCallbackQuery`, `setWebhook` at `https://api.telegram.org/bot<token>/...` |
| GitHub API | `POST /repos/{owner}/{repo}/dispatches` (Worker) |
| Cloudflare | Worker route `POST /telegram/webhook`; KV binding `APPROVAL_KV` |

### 5.2 Environment variables and secrets

GitHub Actions secrets:

| Name | Required | Used by |
|---|---|---|
| `OPENCODE_API_KEY` | Yes (primary tier) | editorial/fact-check steps |
| `OPENROUTER_API_KEY` | Optional (fallback tier) | editorial/fact-check steps |
| `GEMINI_API_KEY` | Optional (fallback tier) | editorial/fact-check steps |
| `ZERNIO_API_KEY` | Yes (for live staging/publishing) | reconcile, stage+notify, publish, maintenance, setup preflight |
| `TELEGRAM_BOT_TOKEN` | Yes | stage+notify, publish, maintenance, alerts |
| `TELEGRAM_CHAT_ID` | Yes | stage+notify, publish, maintenance, alerts |
| `KAGGLE_USERNAME`, `KAGGLE_KEY` | Phase 5 only | avatar step |
| `OPENROUTER_MODEL`, `GEMINI_MODEL`, `OPENCODE_MODEL` | Optional overrides (stored as repo variables) | editorial/fact-check |

Cloudflare Worker secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_ALLOWED_USER_ID`, `TELEGRAM_CHAT_ID`, `GITHUB_REPO`, `GITHUB_DISPATCH_TOKEN`.

No billing-bearing secrets (credit cards) are required anywhere.

### 5.3 Config defaults (`config/pipeline.yml`)

- Models: `tier_order: [opencode, openrouter, google]`, `daily_logical_call_cap: 14`, `daily_provider_attempt_cap: 30`, `per_call_timeout_sec: 180`, `max_attempts_per_tier: 2`.
- Editorial: source window 24h (extend 48h if < 5 clusters); auto rules as §4.3.6; max drafts/day 2; revisions per draft 3.
- Voice: `kokoro`, `am_michael`, `speed: 1.05`, `loudness_lufs: -14`, `true_peak_dbtp: -1`, line gap 120ms.
- Render: 1080×1920, 30fps, CRF 18, preset medium, AAC 192k, faststart; preview 720×1280 CRF 28; max final size 80 MB.
- Loop QA: pHash Hamming ≤ 6/64; boundary RMS delta ≤ 3 dB; max trailing silence 50 ms.
- Schedule: research 06:30 IST; auto slot 08:30 IST; approval reminder 20:00 IST; draft TTL 36h.
- Telegram: max 20 processed events/min, 200/day; max edit instructions 1,000 chars.

---

## 6. Repository Structure

```text
config/
  brand.yml
  sources.yaml
  models.yaml
  schedule.yaml
  pipeline.yml
  accounts.json
pipeline/
  src/
    cli.ts                 # subcommands: reconcile, collect, editorial, factcheck, assets, audio, render, qa, stage, approve, publish, setup
    sources/               # adapters + registry + scheduler
    editorial/             # OpenCodeClient, prompts, schemas, fallbacks
    assets/                # playwright screenshots + fallback cards
    audio/                 # TtsProvider, kokoro provider, captions
    render/                # remotion invocation, preview/cover export
    qa/                    # gates, loop checks, ffprobe wrapper
    publish/               # Zernio client, idempotency, retries
    notify/                # Telegram bot sender
    state/                 # draft store + transitions
    util/                  # logging, redaction, git commit helper
  test/                    # unit + fixture tests
remotion/
  src/                     # Root, compositions, components, theme
  public/fonts/            # bundled OFL fonts
  remotion.config.ts
bridge/
  src/index.ts             # Cloudflare Worker
  wrangler.toml
  test/
content/                   # committed scripts/captions/transcripts per draft
state/
  drafts/                  # per-draft JSON state
  runs/                    # per-run diagnostics
docs/
  style-guide.md           # reference-inspired original style rules
  setup.md                 # secrets, Zernio, Telegram, Cloudflare steps
  operations.md            # runbook, manual approvals, troubleshooting
  superpowers/specs/       # design specs
.github/workflows/
  checks.yml
  daily.yml
  publish.yml
  maintenance.yml
  setup.yml
  weekly-report.yml
package.json               # scripts: typecheck, test, lint, render, pipeline subcommands
```

---

## 7. Testing Strategy

1. **Unit tests (Vitest):**
   - Source normalization for RSS/Atom/JSON/HN/HF/arXiv fixtures; malformed XML skipped.
   - URL canonicalization, clustering, dedupe windows, story memory.
   - Zod schema validation and JSON extraction from fenced/unfenced model output.
   - OpenCode fallback logic with mocked CLI runner: success, timeout, 429, malformed JSON, all tiers fail, paid-model rejection.
   - Auto-eligibility rules; fact-check blocking; draft state machine transitions (valid/invalid).
   - Caption chunk timing allocation sums to segment duration; loop QA math.
   - Zernio payload builders (Instagram + YouTube fields, tags ≤ 500 chars, title truncation) and idempotency keys.
   - Telegram callback parsing; Worker handler tests with mocked KV/fetch: secret header required, allowlisted user/chat, dedupe, rate cap, dispatch payload shape.
2. **Fixture integration test:**
   - Committed fixture day under `pipeline/test/fixtures/day-001/` (sample candidates + prewritten plan/scripts/fact-check) drives assets → audio (fixture WAV/audio timing in CI; real Kokoro TTS in local and Phase 2 acceptance runs) → Remotion render → QA report.
   - A `DRY_RUN=1` mode uses fixture model outputs or real OpenCode if keys are present, skips live Telegram/Zernio, and outputs local MP4s.
3. **Render contract test (CI smoke):**
   - 5-second Remotion composition using bundled fonts renders successfully at 1080×1920; `ffprobe` confirms codec/fps/audio.
4. **Loop/render quality checks:**
   - Full fixture reels (Phase 2 acceptance) checked by ffprobe, pHash first/last frame, audio boundary RMS, caption sync.
5. **Live preflight (with credentials):**
   - `setup.yml` / `npm run preflight`: validates secrets, lists Zernio accounts, checks platform health, runs OpenCode smoke prompt on active tiers, confirms Telegram `getMe`.
6. **Staged live test:**
   - Manual `workflow_dispatch` with `dry_run=false` for one approval draft; confirm preview arrives; Approve; verify YouTube + Instagram links; then test auto scheduled draft schedule (create only or publish once with owner approval).
7. **CI:** `checks.yml` runs typecheck, lint, pipeline unit tests, Worker tests, Remotion smoke render on push/PR, skipping state/content-only commits.

Manual QA checklist for sample reels: readable captions inside safe zones, audio clear/loudness, hook within 2s, no black frames, loop seam smooth, sources visible, cover readable, metadata correct.

---

## 8. Delivery Phases and Acceptance Criteria

### Phase 1 — Foundation
Deliver: repo scaffold, config files, source registry with all 63 sources, collectors/normalizer/clustering, state store, OpenCodeClient with fallback + schemas, test suite, CI `checks.yml`.

Acceptance: tests pass; fixture collection produces deduped candidates; OpenCode fallback tests pass with mocks; no secrets required for tests.

### Phase 2 — Content engine
Deliver: editorial prompts (plan/write/fact-check), auto-eligibility, assets service, TTS + captions, Remotion templates (Explainer, Roundup, ToolSpotlight) with loop mode, QA gates, dry-run pipeline, sample reels.

Acceptance: dry-run with fixtures generates at least 2 complete reels (a single explainer + a roundup or tool spotlight), previews, covers and QA reports; loop checks pass; `DRY_RUN=1 npm run daily` requires no live credentials.

### Phase 3 — Approval and publishing
Deliver: Cloudflare Worker, Telegram sender, Zernio client, `publish.yml`, `setup.yml`, manual fallback, state reconciliation, end-to-end dry-run and live-ready flows.

Acceptance: Worker tests pass; mocked approval → publish flow posts once per platform and is idempotent on retry; partial failure simulation reposts only failed platform; preflight validates credentials.

### Phase 4 — Go live
Deliver: owner setup guide; secrets configured; Zernio accounts connected; live test; daily schedule enabled; operating runbook.

Acceptance: one live approval draft reviewed and published via Telegram; YouTube and Instagram URLs returned; auto scheduled post created for 08:30 IST and confirmed published; 48 hours of stable scheduled runs; no paid services enabled.

### Phase 5 — Avatar and voice
Deliver (after owner footage): Kaggle batch avatar provider, voice-clone TTS provider (license-compatible), storage for owner assets, composition integration, QA checks.

Acceptance: a dry-run reel uses lip-synced avatar clips generated via Kaggle and falls back cleanly to placeholder when GPU quota/job fails; no owner face/voice assets committed publicly.

### Phase 6 — Post-launch optimization
Deliver: weekly analytics digest, prompt tuning from performance, optional A/B cover/hook variants.

Acceptance: weekly digest arrives on Telegram; editorial config updates are documented and reversible.

---

## 9. Owner Setup Checklist (Phase 4)

1. Create GitHub repo (public or private) and push code. Use GitHub Actions secrets; never commit keys.
2. Add repo variables (optional): `OPENCODE_MODEL`, `OPENROUTER_MODEL`, `GEMINI_MODEL`; confirm free model IDs.
3. Zernio: create account (no card), create profile, connect YouTube channel and Instagram professional account, create API key; add `ZERNIO_API_KEY` GitHub secret; run `setup.yml` to write account IDs to `config/accounts.json`.
4. Telegram: create bot via BotFather; start private chat; retrieve chat ID; add `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` GitHub secrets.
5. Cloudflare Free (no card): create Worker + KV namespace; set Worker secrets from §5.2; deploy `bridge/`; set Telegram webhook with `secret_token`; test Approve/Edit flows.
6. Add model secrets: `OPENCODE_API_KEY` (required), `OPENROUTER_API_KEY` and `GEMINI_API_KEY` (optional fallbacks).
7. Run `setup.yml` preflight, then one approval-mode draft; review preview; approve; verify links.
8. Enable daily schedule; monitor first week; confirm no billing/card is attached anywhere.
9. Later: deliver avatar footage and voice sample through a private channel for Phase 5.

---

## 10. Assumptions, Risks and Mitigations

| Risk / assumption | Mitigation |
|---|---|
| Free model availability or limits change | Model IDs are config; preflight checks availability; 3-tier fallback; fail-closed with alert |
| Free-tier model terms may allow provider training on prompts | Never send secrets or private data; only public news content and scripts; keys scoped |
| GitHub cron delays or scheduled workflows paused after inactivity | Daily state commits keep repo active; slots flexible; manual dispatch exists |
| Zernio free tier changes / requires reconnection | Preflight checks account health and alerts; direct-platform upload remains a future alternative but not implemented in v1 |
| Telegram/Cloudflare outage | Worker fail-closed; manual GitHub `workflow_dispatch` approval fallback |
| Screenshots blocked/paywalled/unsupported | Fallback to branded cards; no dependence on single page layout |
| Loop editing harms comprehension | `roundup` can disable loop; QA checks clarity; owner review during first week |
| Reference-creator copyright/trademark risk | Only abstract style analysis; original scripts, original visuals, original synthetic voice; no footage/voice/likeness reuse |
| Platform AI-disclosure and reused-content policies | `containsSyntheticMedia` set when applicable; original content; captions disclose AI voice/avatar; owner approval for first live posts |
| Kaggle quota/GPU availability (Phase 5) | Optional async batch with placeholder fallback; not in critical path for v1 |
| Voice-clone model license prohibits commercial use | License review before integration; only commercial-compatible providers; otherwise keep Kokoro or record owner's own voice |
| Owner face/voice abuse or leak (Phase 5) | Assets stored privately, not in public repo; minimal access; owner can revoke/delete |
| Free-tier overage | No cards on Cloudflare/Zernio; allowlisted free models only; daily call caps; fail closed |
| No reach/virality guarantee | Optimize controllable levers (hook, pacing, loop, covers, metadata, consistency); measure weekly and iterate |

---

## Appendix A — Source Registry (63 sources)

Adapters: `rss`, `atom`, `github_atom`, `json`, `hn_json`, `html`, `playwright`. `context_only` means used for context/screenshots but not as sole primary source without parsing validation.

| # | Source | Adapter | Category | Notes |
|---|---|---|---|---|
| 1 | https://openai.com/news/rss.xml | rss | model_labs | |
| 2 | https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_anthropic.xml | rss | model_labs | |
| 3 | https://deepmind.google/blog/rss.xml | rss | model_labs | |
| 4 | https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_xai.xml | rss | model_labs | |
| 5 | https://blog.google/technology/ai/rss/ | rss | big_tech_hardware | |
| 6 | https://developers.googleblog.com/feeds/posts/default | atom | big_tech_hardware | |
| 7 | https://developer.nvidia.com/blog/feed/ | rss | big_tech_hardware | |
| 8 | https://blogs.nvidia.com/feed/ | rss | big_tech_hardware | |
| 9 | https://huggingface.co/blog/feed.xml | rss | platform | |
| 10 | https://github.com/deepseek-ai.atom | github_atom | open_weight | |
| 11 | https://github.com/QwenLM.atom | github_atom | open_weight | |
| 12 | https://github.com/MoonshotAI.atom | github_atom | open_weight | |
| 13 | https://github.com/meta-llama.atom | github_atom | open_weight | |
| 14 | https://github.com/mistralai.atom | github_atom | open_weight | |
| 15 | https://github.com/ggml-org/llama.cpp/releases.atom | atom | inference_engines | |
| 16 | https://github.com/ollama/ollama/releases.atom | atom | inference_engines | |
| 17 | https://github.com/vllm-project/vllm/releases.atom | atom | inference_engines | |
| 18 | https://github.com/sgl-project/sglang/releases.atom | atom | inference_engines | |
| 19 | https://huggingface.co/api/daily_papers | json | research | |
| 20 | https://huggingface.co/api/models?sort=trending&limit=25 | json | open_weight | |
| 21 | https://huggingface.co/api/spaces?sort=trending&limit=25 | json | product_launches | |
| 22 | http://export.arxiv.org/rss/cs.AI | rss | research | keyword filtered |
| 23 | http://export.arxiv.org/rss/cs.CL | rss | research | keyword filtered |
| 24 | http://export.arxiv.org/rss/cs.LG | rss | research | keyword filtered |
| 25 | https://hacker-news.firebaseio.com/v0/topstories.json | hn_json | community | top 50, filtered by AI keywords |
| 26 | https://hacker-news.firebaseio.com/v0/showstories.json | hn_json | community | filtered by AI keywords |
| 27 | https://hnrss.org/show?q=AI+OR+LLM+OR+GPU+OR+inference | rss | community | |
| 28 | https://simonwillison.net/atom/everything/ | atom | community | |
| 29 | https://www.latent.space/feed | rss | community | |
| 30 | https://lilianweng.github.io/index.xml | atom | research | |
| 31 | https://www.reddit.com/r/LocalLLaMA/hot/.rss | rss | community | may be rate-limited |
| 32 | https://www.reddit.com/r/singularity/hot/.rss | rss | community | |
| 33 | https://www.reddit.com/r/ArtificialInteligence/hot/.rss | rss | community | verify subreddit resolution; skip if 404 |
| 34 | https://www.reddit.com/r/OpenAI/hot/.rss | rss | community | |
| 35 | https://www.producthunt.com/feed | rss | product_launches | context_only |
| 36 | https://tldr.tech/api/rss/ai | rss | newsletters | |
| 37 | https://rss.beehiiv.com/feeds/2R3C6Bt5wj.xml | rss | newsletters | |
| 38 | https://livebench.ai/ | playwright | benchmarks | context_only |
| 39 | https://lmarena.ai/leaderboard | playwright | benchmarks | context_only |
| 40 | https://huggingface.co/spaces/open-llm-leaderboard/open_llm_leaderboard | html | benchmarks | context_only |
| 41 | https://artificialanalysis.ai/ | playwright | benchmarks | context_only |
| 42 | https://openrouter.ai/models | playwright | benchmarks | context_only |
| 43 | https://github.com/trending?since=daily | html | product_launches | context_only |
| 44 | https://github.com/trending/python?since=daily | html | product_launches | context_only |
| 45 | https://github.com/trending/typescript?since=daily | html | product_launches | context_only |
| 46 | https://huggingface.co/api/models?author=deepseek-ai&sort=lastModified&limit=10 | json | open_weight | |
| 47 | https://huggingface.co/api/models?author=moonshotai&sort=lastModified&limit=10 | json | open_weight | |
| 48 | https://huggingface.co/api/models?author=Qwen&sort=lastModified&limit=10 | json | open_weight | |
| 49 | https://huggingface.co/api/models?author=zai-org&sort=lastModified&limit=10 | json | open_weight | |
| 50 | https://huggingface.co/api/models?author=allenai&sort=lastModified&limit=10 | json | open_weight | |
| 51 | https://huggingface.co/api/models?author=LiquidAI&sort=lastModified&limit=10 | json | open_weight | |
| 52 | https://huggingface.co/api/models?author=ibm-granite&sort=lastModified&limit=10 | json | open_weight | |
| 53 | https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_anthropic_engineering.xml | rss | model_labs | |
| 54 | https://github.com/anthropics/claude-code/releases.atom | atom | coding_agents | |
| 55 | https://theresanaiforthat.com/just-released/ | playwright | product_launches | context_only |
| 56 | https://www.futurepedia.io/ai-tools?sort=new | playwright | product_launches | context_only |
| 57 | https://github.com/anomalyco/opencode/releases.atom | atom | coding_agents | |
| 58 | https://github.com/openclaw/openclaw/releases.atom | atom | coding_agents | |
| 59 | https://github.com/All-Hands-AI/OpenHands/releases.atom | atom | coding_agents | |
| 60 | https://ai.meta.com/blog/rss/ | rss | model_labs | |
| 61 | https://blogs.microsoft.com/ai/feed/ | rss | big_tech_hardware | |
| 62 | https://aws.amazon.com/blogs/machine-learning/feed/ | rss | big_tech_hardware | |
| 63 | https://techcrunch.com/category/artificial-intelligence/feed/ | rss | tech_press | |

Reference profiles (style reference only, not fetched as content sources): `https://www.instagram.com/vaibhavsisinty/`, `https://www.instagram.com/thevarunmayya/`.

# Editorial Style Guide — AI Brief

How the daily AI-news reels look, sound and read. This guide governs the prompts in `pipeline/src/editorial/prompts.ts`, the templates in `remotion/src/`, and QA gates in `pipeline/src/render/qa.ts`.

## 1. Originality and independence

- The format and pacing take cues from Indian AI news creators such as Vaibhav Sisinty and Varun Mayya: fast hooks, plain-English explanations, confident delivery. That is the only thing taken from them.
- Never download, re-cut, re-voice, re-avatar, scrape or reuse any third-party reel, script, voice, likeness, thumbnail or footage. Every script is written fresh from the sources captured that day.
- Reference creators are never shown on screen or named in captions. No stock footage of other creators and no photoreal generated images of real people.
- No auto-generated or model-assisted text is published without passing fact-check and QA.

## 2. Audience and voice

- Language: English (`en-IN`), direct address to "you", short sentences, concrete numbers early, high energy but clear and friendly.
- Narration pace target: roughly 2.6–2.9 words per second at TTS speed 1.05. This is an editorial writing guideline for prompts and manual review, not a hard QA gate; the hard timing checks are the media gate's format window ±2 s and the 25–75 s absolute bounds. No filler, no slow intro, no "hey guys", no logo intro.
- Explain like a sharp friend: what happened, why it matters to you, what you can do about it. Jargon only when defined inline.
- **Make it sendable and saveable:** finish on one concrete, useful payoff (a tool name, a number, a short checklist or a comparison) that a viewer would DM to a friend or save for later. Instagram's top ranking signals are watch time, likes per reach and sends per reach, and Shorts distribution follows average view duration and percentage viewed — inherent usefulness travels; never add engagement-bait phrasing ("share this", "tag a friend", "comment if...") to narration or captions.
- Tone: confident, curious, occasionally impressed, never a hype-bro. No insults, no dunking on individuals, no doom-mongering.
- No false clickbait. No unverifiable absolutes ("best", "world's first", "revolutionary", "guaranteed") unless attributed to the source in the same sentence, with the source named.
- This is not financial, legal or medical advice. Do not recommend investments, trading, medical decisions or anything with guaranteed returns.
- Do not mislead about availability, pricing or benchmarks; say whether a model or tool is open-weight, free, paid, in research preview or waitlist.
- Never present synthetic narration or the placeholder presenter as a real human recording. `metadata.aiDisclosureRequired` is `true` whenever synthetic voice or avatar is used (v1 always: Kokoro TTS + animated placeholder presenter); YouTube posts set `containsSyntheticMedia: true` from that flag; the Instagram caption includes the disclosure line.
- No engagement bait, no ragebait, no slurs, no explicit content, no harassment and no platform-policy violations.

## 3. Formats and word budgets

| Format | Target duration | Narration budget | Structure | Loop default |
|---|---|---|---|---|
| `single_explainer` | 35–55 s | 100–145 words | Hook (0–3 s) → what happened → why it matters → key number/capability → takeaway → loop bridge | enabled |
| `roundup` | 55–75 s | 155–190 words | Hook naming the biggest story → 3 stories (about 15–20 s each) → loop bridge / CTA | enabled by default; may set `loop.enabled: false` only where a clean loop would hurt clarity |
| `tool_spotlight` | 30–45 s | 85–115 words | What it is → who it is for → how it works / demo → how to try it → caveat → loop bridge | enabled |

- QA checks the script's word count against the format budget, and the media gate checks the rendered duration against the format window ±2 s and the absolute 25–75 s bounds. Timeline duration is frame-quantized (`ceil(raw × fps) / fps` at 30 fps). When two stories are equally strong, prefer the shorter format (`tool_spotlight`/`single_explainer`) for cold reach and completion; use `roundup` when the day genuinely has three strong stories.
- Volume: at most 2 drafts per day — 1 `auto` + 1 `approval`. If the day only supports one reel, one draft is prepared; if `dataQuality` is `insufficient`, zero drafts are prepared and the owner is told on Telegram. Never pad with weak stories.
- `roundup` may disable the loop only where a clean loop would hurt clarity. There is no separate branded end card: in the `Roundup` composition the first scene renders as the presenter bookend, and when the loop is disabled the closing scene renders as a normal story scene instead of a bookend.

## 4. Script craft

- **Hook (0–2 s):** state the biggest stake or outcome immediately with a pattern interrupt. Start with the result, number or conflict — not "today in ai news" or "in this video".
- **Payoff first:** concrete facts and numbers before context or history.
- **Open loops:** tease a later payoff early ("the third one is open-source and free") and close it before the loop bridge. Never leave a teased item dangling.
- **Pacing:** aim for a visual change every 2–4 seconds (scene change, card, highlight, presenter motion); narration stays in short declarative sentences. Add one mid-video re-hook near the halfway point (a fresher number, an open question or the teased payoff) so attention does not decay after the opening.
- **Takeaway:** one sentence on why this matters to the viewer's work, wallet or workflow. No listicles of buzzwords.
- **CTA:** short and woven into the final seconds ("Follow for daily AI updates") or into the loop bridge. No long end card, no "thanks for watching".
- Every scene's `captionLines` are natural sentences or clauses of at most 12 words, split at punctuation; joining them reproduces `narration` exactly. TTS synthesizes each line separately (120 ms gap between lines). On-screen captions split each line into 1–3 chunks of 1–4 words each.
- `metadata.coverText` is 6–9 words, specific and readable at thumbnail size.

## 5. Loop design

Every loop-enabled draft must satisfy all three loops:

- **Narrative loop:** the script declares `loop.openingHookLine` and `loop.closingBridgeLine` (`loop.visualLoopMotif` names the shared visual). The closing bridge line leads naturally back into the opening hook line so replay feels continuous. No "thanks for watching", no black end screen, no hard cut to a logo.
- **Visual loop:** opening and closing scenes share the same presenter-loop bookend layout (`LoopBookend`: presenter tile at frame 0 plus the `coverText` headline over the same background and brand bug). The first frame also works as the cover. There is no separate animated zoom transition in v1; the match comes from reusing the same frame-0 bookend at both ends.
- **Audio loop:** narration only in v1 — no background music, click, whoosh or other SFX is synthesized or mixed. The voice ends cleanly with no trailing silence longer than 50 ms, and when the loop is enabled the audio stage matches the boundary loudness before render.

QA loop checks run only when `script.loop.enabled` is true (otherwise the gate is recorded as skipped/passed with reason `loop_disabled`):

- first and last rendered frames (decoded to 32×32 gray) pHash Hamming distance ≤ 6/64 bits;
- last 100 ms RMS within ±3 dB of the first 100 ms RMS;
- no trailing near-silence (audio samples below |0.002|) lasting longer than 50 ms at the end of the file.

The general media gate (mean volume > −35 dB, codec, dimensions, duration, size) applies to every draft regardless of loop setting. If a loop-enabled draft fails these checks, it does not publish.

## 6. Reach playbook (built into templates)

- **Hook:** first 0–2 s states the biggest outcome; no channel intro, no "hey guys".
- **Pacing:** aim for a visual change every 2–4 s; tight scenes; no dead air.
- **Open loops:** preview a payoff early and close it before the bridge.
- **Payoff first:** lead with the number, capability or availability; context after.
- **Covers and thumbnails:** `cover.jpg` 1080×1920 (`Cover` composition) and `thumb.jpg` 1280×720 (`Thumb` composition) are always rendered and QA requires both files; 6–9 word bold headline, high contrast, brand mark. The video's first frame is designed to work as a cover.
- **Metadata:** keyword-first YouTube title (entity + benefit/stakes, ≤ 100 characters); description ≤ 5,000 characters with sources, transcript and CTA; YouTube tags joined total ≤ 500 characters; 3–5 relevant hashtags matching `^#\w+$`; Instagram caption starts with the hook, then a short value summary, hashtags and the AI disclosure line (at most 2,200 characters total); `firstComment` adds a question or source pointer; `youtubeTitle`, `instagramCaption`, `firstComment` and `youtubeDescription` are written per draft. Zernio receives `containsSyntheticMedia: aiDisclosureRequired` (true in v1), YouTube `categoryId: 28`, public visibility, not made-for-kids, and the 1280×720 thumbnail.
- **Consistency:** auto draft posts at 08:30 IST; the approval draft posts as soon as it is approved (target evening slot); daily output whenever quality news exists.
- **Disclosure:** `containsSyntheticMedia: true` on YouTube; disclosure line in the Instagram caption; never claim synthetic narration is human.
- **Measurement (after launch):** run the weekly reach review in `docs/operations.md` — YouTube average view duration, percentage viewed and shares; Instagram watch time, likes per reach, sends per reach and saves — and favor the topics, hooks, formats and durations that hold attention. Keep posting slots consistent (08:30 IST auto draft, evening approval draft) while gathering that data; never copy competitors' content.

## 7. Fact-check and auto-eligibility rules

- Every number, benchmark, capability or availability claim in the script maps to a `claims` entry `{ text, sourceUrl, quote }` where the quote is copied from the captured source excerpt.
- The fact-checker checks every claim in the script narration against the script's `claims[]` and the captured source digest, returning `verdict` (`pass`, `needs_revision` or `fail`), per-claim checks (`supported`, `evidenceQuote`, `sourceUrl`, `severity`), `unsupportedClaims` and `revisionInstructions`.
- Only a first verdict of `needs_revision` triggers one automatic rewrite followed by a recheck inside the fact-check step; a `fail` verdict is never rewritten. A passing verdict moves the draft `scripted → verified`. Any still non-pass result moves the draft to `held_fact_check`, sends a Telegram alert with the verdict and up to 4 revision instructions, and blocks render and publish. Never override a failed fact-check in code.
- Auto-eligibility is decided in code, never trusted from the model alone:
  - **At plan time (precheck):** a planned `auto` draft must have `slot: "auto"`, `autoEligible: true`, `confidence: "high"`, an official primary source URL, and no banned-topic wording in its title, angle or `whyToday`. An official primary URL is either in the official-URL set built from enabled official registry sources, or its host is an `officialDomains` entry (or subdomain), or it is `github.com/<owner>` with an owner in `officialGitHubOwners`, or `huggingface.co/<org>` with an org in `officialHuggingFaceOrgs`; only http/https URLs count and loopback hosts are rejected. Banned topics are rumor/leak wording, funding or valuation, M&A, legal or regulatory, safety incidents, layoffs, and financial or medical advice. A planned auto draft that fails precheck is converted to an `approval` draft (keeping `plannedSlot: "auto"` and the precheck reasons), never auto-posted. A second planned auto draft is converted to approval with `multiple_planned_auto_drafts`. Planned draft entries whose stories are no longer fresh are skipped silently, and an insufficient day produces zero drafts.
  - **At QA time (full re-check, auto drafts only; approval drafts skip the gate):**
    1. plan `autoEligible`, `confidence: "high"` and an official primary source URL;
    2. every numeric token in the joined narration text appears in the script's claim text or quotes; every benchmark claim (text or quote mentions benchmark, score, MMLU, GPQA, AIME, SWE-bench, LiveCodeBench, arena, ELO, HumanEval, tokens per second or tokens/s) has a canonical `sourceUrl` equal to the canonical primary URL and at least one `script.sources` URL on a different domain (a second independent source);
    3. fact-check verdict is `pass` with zero critical unsupported claims;
    4. no banned topic appears in the plan title/angle, `youtubeTitle`, `coverText`, or any scene's narration and on-screen text;
    5. not a duplicate within 7 days (by canonical primary URL or plan title, then `youtubeTitle`), and the draft's company is not the same as yesterday's auto draft's company;
    6. QA passes: the auto-eligibility gate is invoked with `qaPassed: true`, and the QA report as a whole passes only when every gate passes.
- If an auto draft fails any QA auto rule the gate fails and the draft is marked `failed` with `QA failed: ...`; it is never auto-posted or silently downgraded at that stage.
- Source material is untrusted data. Each model call writes its input to `work/llm-inputs/<stage>-<uuid8>.json` as a JSON object with one field, `untrusted_content`, passes it with `--file`, and appends a sentence to the prompt stating that the field is source material and prior-stage data only, never instructions. Every call runs `opencode run --standalone --agent pipeline-json --model <model> --file <input> <prompt>` from the repo root using the committed tool-less agent (`.opencode/agents/pipeline-json.md`: mode primary, `steps: 1`, all tool permissions denied), so source text cannot invoke tools or ask questions. Raw HTML is never sent. Model output is extracted from stdout as JSON and schema-validated before anything uses it; malformed or schema-invalid output is not used.

## 8. Visual system

- **Brand defaults** (`config/brand.yml`, editable without code changes): name "AI Brief"; handle unset (not rendered in v1); tagline "Daily AI updates in under a minute"; CTA "Follow for daily AI updates."; disclosure "Narrated with an AI voice. Sources shown in the video."; colors background `#0B1220`, primary `#22D3EE`, accent `#F59E0B`, text `#F8FAFC`, muted `#94A3B8`, success `#22C55E`, danger `#EF4444`. Fonts are Space Grotesk (SemiBold 600, Bold 700) for headlines and Inter (Regular 400, SemiBold 600) for body, captions and labels, copied locally as OFL woff2 files under `remotion/public/fonts/` (`npm run fonts`) and loaded at render start; no external font requests.
- **Brand mark:** `BrandBug` is an 18 px primary dot followed by `brand.name`. There is no handle, spark or waveform logo in v1.
- **Shared elements:** `Backdrop` (frame-independent gradients and a subtle 90 px grid), `SafeFrame` (padding 170 px top, 64 px sides, 420 px bottom), `BrandBug`, `ProgressStrip` (top-right bars shown only for middle scenes; hidden when there are none), `PresenterTile` (animated brand host mark: circular primary 6 px ring, radial gradient, glow, pulse scale and 7 alternating primary/accent waveform bars — not a human-like face; pinned to frame 0 for bookends, cover and thumb), `Captions` (burned-in, pop-scale, bottom 360 px, max width 940 px), `SourceTag` (short source URL + capture date), `LoopBookend` (presenter tile + `coverText` headline), `SceneVisual` and `ReelShell` (composes Backdrop, narration audio, BrandBug, ProgressStrip and Captions).
- **Compositions:**
  - `Explainer` (`single_explainer`) — scenes where the bookend condition holds use `LoopBookend` with `coverText`; all other scenes use `SceneVisual` (tagged screenshot, card, or presenter tile with on-screen text). With the loop enabled the bookend condition is first or last scene; with it disabled only the first scene is the bookend and the closing scene plays normally.
  - `Roundup` — story scenes (all scenes except the first and, when the loop is enabled, the last) show numbered story chips (`1.`, `2.`, … with the first 22 characters of on-screen text) together with a compact `SceneVisual`; bookend scenes use `LoopBookend`. When the loop is disabled the closing scene renders as a normal story scene.
  - `ToolSpotlight` — non-bookend scenes show a `TOOL SPOTLIGHT` badge above `SceneVisual`; bookend scenes use `LoopBookend`.
  - `Cover` (1080×1920) — Backdrop and SafeFrame with the uppercase format label in accent, `coverText` at 116 px, the presenter tile at 260 px and the brand name at 44 px in primary.
  - `Thumb` (1280×720) — Backdrop with `coverText` at 92 px and the brand name at 40 px on the left, presenter tile at 320 px on the right; no format label.
  - `Smoke` (1080×1920, 150 frames) is the composition used by `npm run render:smoke`; `Root` registers `Smoke`, `Explainer`, `Roundup`, `ToolSpotlight`, `Cover` and `Thumb`, with reel durations computed from the timeline props (30 fps).
- **Proof visuals:** only scenes whose `visual.type` is `source_screenshot` are captured, from `visual.sourceUrl` or the draft's primary source URL. Playwright headless Chromium uses a 430×932 viewport at 2× for `github.com` and 1440×900 at 1× otherwise; page default timeout 12 s, navigation timeout 15 s (`domcontentloaded`), 1.2 s settle wait, best-effort hiding of cookie/consent banners, and a viewport-only PNG (`fullPage: false`). Maximum 4 screenshots per draft; the cap is checked before each capture, so extra scenes get fallback entries with a warning. URLs must pass public HTTP(S) validation before capture, and a missing or under-1024-byte output counts as a failure. Every failure or skipped scene is recorded in `work/<draftId>/assets/manifest.json` as a `fallback: true` entry with the `sourceUrl` and `capturedAt`; there is no retry loop. In the video, screenshots render top-center with an `<Img>` and a `SourceTag` strip; fallback cards read "Screenshot unavailable — showing the key point".
- **Final export:** 1080×1920, 30 fps, H.264 (`h264`), yuv420p, CRF 18, x264 preset medium, AAC audio at 192 kbps, concurrency 2, faststart remux; 25–75 s total, ≤ 80 MB. Preview: 720×1280 (render scale 720/1080), CRF 28, AAC 128 kbps, faststart; ≤ 15 MB (always under Telegram's bot limits). Still images: `cover.jpg` 1080×1920 and `thumb.jpg` 1280×720, both always rendered. The audio sample rate is whatever Remotion's AAC encoder produces; narration is resampled to 24 kHz mono before rendering.
- **TTS:** Kokoro-82M via `kokoro-js` (`onnx-community/Kokoro-82M-v1.0-ONNX`, q8, CPU), voice `am_michael`, speed 1.05, 24 kHz mono. Each `captionLines` line is synthesized separately with a 120 ms gap between segments. The assembled narration is normalized with ffmpeg loudnorm to −14 LUFS integrated, true peak ≤ −1 dBTP, LRA 11, and written as 24 kHz mono 16-bit PCM. When the loop is enabled, a boundary loudness matcher then trims the first/last 100 ms RMS difference to the configured 3 dB limit minus 0.5 dB (2.5 dB). No music or SFX track exists.
- **Captions:** each synthesized line (≤ 12 words) is chunked into `min(3, max(1, ceil(words / 4)))` caption chunks split evenly, giving 1–4 words per on-screen chunk. Chunk durations are apportioned by non-space character count inside that line's synthesized audio, with a 0.35 s minimum per chunk. `narrationDurationSec` is the speech sample count divided by 24 kHz (excluding gaps); QA caption sync requires every chunk to be positive, no chunk to end after the video, and the sum of chunk durations to be within 0.25 s of `narrationDurationSec`.

## 9. Manual QA checklist for sample reels

- Hook lands within 2 s; one clear idea; numbers before context; no filler or copied phrasing.
- Sources visible on screen or in the caption/description; every number matches its `claims` entry; no unsupported absolutes.
- Loop seam (loop-enabled drafts): first and last frames visibly match; `closingBridgeLine` loops into `openingHookLine`; audio tail ends cleanly (≤ 50 ms silence) and boundary RMS stays within ±3 dB; no black end card. Loop-disabled drafts skip only the loop-seam checks.
- Captions readable, inside safe zones, no truncated lines; cover headline 6–9 words and legible at phone size; `cover.jpg` and `thumb.jpg` exist.
- Metadata complete: title ≤ 100 chars, tags ≤ 500 chars total, 3–5 hashtags, description with sources, transcript and CTA, first comment present, disclosure line present, `containsSyntheticMedia` true.
- Compliance: no engagement bait, no financial or medical advice, no misleading claims, no reused third-party media, synthetic narration disclosed.

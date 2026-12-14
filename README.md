# VoiceMorph

A dark, futuristic voice-changer web app with two modes:

| Mode | What it does | Where it runs | Works out of the box? |
|---|---|---|---|
| **A · Preset Voice Changer** | 10 voice styles + pitch, speed, echo, reverb, intensity | 100 % in the browser (Web Audio API + custom DSP) | ✅ Yes — no server needed for the processing |
| **B · Reference Voice Conversion** | Converts *your* recording to sound like an uploaded reference voice | Node/Express backend → a real AI voice-conversion model | ⚠️ **Needs an AI backend** (you configure a provider; none is bundled) |

> Without AI credentials, Mode B shows *“AI conversion is not configured”* and the API answers **HTTP 501**. It never returns your original audio pretending it was converted.

---

## 1. Quick start (local)

Requirements: **Node.js 20.3+** and a modern browser (Chrome, Edge, Firefox, Safari).

```bash
cd backend
npm install
cp ../.env.example ../.env      # optional for presets; required for AI mode
npm start
```

Open **http://localhost:3000** (microphone access requires `localhost` or HTTPS — opening `index.html` as a `file://` URL will not work).

Preset mode works immediately. Mode B shows a banner until you complete section 3.

## 2. Project structure

```
voicemorph/
├─ index.html            UI markup
├─ style.css             Dark glassmorphism theme, responsive
├─ script.js             UI: recorder, uploads, players, API calls
├─ audio-engine.js       DSP: pitch/speed (WSOLA), preset effect chains, echo, reverb, WAV export
├─ .env.example          All configuration options
├─ backend/
│  ├─ server.js          Express app, security headers (CSP), static allow-list
│  └─ src/
│     ├─ config.js       Reads .env
│     ├─ upload.js       Multer (disk, random names), magic-byte audio sniffing
│     ├─ jobs.js         In-memory job store, TTL cleanup
│     ├─ routes/voice.js /api/voice/* endpoints
│     └─ providers/      index.js · replicate.js · custom.js · errors.js
└─ README.md
```

## 3. Configuring real AI voice conversion

VoiceMorph does **not** ship a model. You connect one of two provider types in `.env`.
Restart the server after editing `.env`. `GET /api/voice/status` (and the banner in Mode B) tells you whether it is configured and what is missing.

### Option 1 — Replicate (hosted models, easiest)

1. Create an account at <https://replicate.com> and an API token.
2. Pick a **voice-conversion / voice-cloning model that accepts two audio inputs** (a source recording and a reference/target voice). Search Replicate for “voice conversion” or “zero-shot voice conversion”. Check each model's **licence and terms** before using it.
3. Open the model's **API** tab and note (a) the **version hash** (or `owner/name`) and (b) the **exact input field names** for the source audio and the reference audio. These differ per model.
4. Edit `.env`:

```env
AI_PROVIDER=replicate
REPLICATE_API_TOKEN=r8_xxx
REPLICATE_MODEL_VERSION=<version hash>        # or REPLICATE_MODEL=owner/name
REPLICATE_SOURCE_FIELD=<name of the source audio input>
REPLICATE_REFERENCE_FIELD=<name of the reference audio input>
# optional: map the UI settings onto model inputs
REPLICATE_PITCH_FIELD=<e.g. the model's semitone / pitch input>
REPLICATE_QUALITY_FIELD=<e.g. the model's steps input>   # receives fast | balanced | high
REPLICATE_EXTRA_INPUT={"some_param":123}      # fixed extra inputs (JSON)
```

The server uploads both files to Replicate's file API, creates a prediction, polls it, downloads the result, and deletes the uploaded inputs from Replicate (best effort).

### Option 2 — Your own model server (Seed-VC, RVC, OpenVoice… wrapped in HTTP)

```env
AI_PROVIDER=custom
CUSTOM_VC_URL=https://your-gpu-server.example.com/convert
CUSTOM_VC_API_KEY=optional-bearer-token
```

Contract: VoiceMorph sends `multipart/form-data` with fields `source`, `reference`, `pitch_shift` (integer), `quality` (`fast|balanced|high`). Your server must respond with **audio bytes** (`Content-Type: audio/*`) or JSON `{"audio_url": "https://…"}`.

### What has and has not been tested
The frontend, preset DSP, upload validation, job lifecycle, single-use download and temp-file cleanup were tested end-to-end. The **Replicate and custom adapters were tested against a local stand-in server only (protocol level)** — not against a live paid model, because model identifiers and input names are specific to the model you choose. Expect to adjust the `.env` field names on first use.

## 4. How the preset engine works (Mode A)

**Hear before you choose:** clicking a voice card instantly plays a short preview (🔊 animated indicator on the card). Previews use *your* audio (first 5 s) once you record/upload something; before that they use a **built-in synthesized demo voice** (a formant synthesizer — it sounds artificial, but it makes every effect audible). Click the same card again or press *Stop preview* to stop. Releasing any slider re-renders the preview, so you can hear Pitch/Speed/Echo/Reverb/Intensity changes immediately. After *Convert Voice*, the converted result starts playing automatically so you can compare it with the original.


* **Pitch & speed are independent**: resampling + WSOLA time-stretch.
* **Sub-octave layer** (Deep, Monster, Cinematic): an extra copy one octave lower is mixed in for real body and weight (skipped for clips over 90 s).
* **Voice character**: per-preset Web Audio graph — EQ, ring-modulator + comb filter + bit-crusher (Robot), distortion + growl tremolo (Monster), vibrato + flanger + ring-mod (Alien), nasal formant boost + bounce (Cartoon), narrow-band + hiss (Radio), long pre-delayed hall (Cinematic).
* **Echo**: feedback delay. **Reverb**: convolution with a generated impulse response.
* **Intensity** scales the character (EQ gain, distortion, ring-mod/vibrato depth). Selecting a preset loads its recommended slider values; **Reset** restores them.
* Output: mono, 16-bit **WAV**, peak-normalised.

Honest limits: this is classic DSP, not AI. Large pitch shifts can sound artificial and formants are not preserved (the EQ simulates timbre). Browser processing is capped at 3 minutes of audio.

## 5. API

| Method & path | Purpose |
|---|---|
| `GET /api/voice/status` | `{configured, provider, missing[], maxUploadMb}` |
| `POST /api/voice/convert` | multipart: `source`, `reference`, `consent=true`, `settings` (`{"pitchShift":0,"quality":"balanced"}`) → `202 {jobId}` · `501` not configured · `400/413/415/429` errors |
| `GET /api/voice/jobs/:id` | `{status: queued|processing|succeeded|failed|canceled, stage, elapsedMs, error}` |
| `GET /api/voice/jobs/:id/result` | Converted audio. **Single-use**: deleted right after it is sent |
| `DELETE /api/voice/jobs/:id` | Cancel / discard |

Progress in Mode B is real: the UI shows the server's stage and elapsed time, and an intentionally indeterminate bar (no invented percentages).

## 6. Privacy & security design

* Mode A never uploads audio.
* Mode B requires an explicit **consent checkbox** (enforced again on the server: `consent_required`).
* Uploads go to a private temp directory with random filenames; type is verified by **file signature (magic bytes)**, not just extension/MIME; size limited by `MAX_UPLOAD_MB`.
* Source + reference files are **deleted as soon as processing ends**; the result is deleted after one download or after `JOB_TTL_SECONDS` (default 10 min). Nothing is stored permanently, nothing is publicly addressable (job IDs are random UUIDs).
* API keys live only in `.env` on the server. `.env` and `backend/` are never served (static allow-list).
* Helmet + strict CSP, rate limiting (`RATE_LIMIT_MAX` per window), concurrency cap, `Permissions-Policy` limiting the microphone to your origin.
* Your AI provider has its own retention policy — review it. Only convert voices you own or have permission to use.

## 7. Deployment

The app needs **HTTPS** in production (browsers block the microphone otherwise).

**VPS (Ubuntu) with nginx + pm2**
```bash
cd backend && npm ci --omit=dev
npm i -g pm2 && TRUST_PROXY=1 pm2 start server.js --name voicemorph
```
Put nginx (or Caddy) in front with a Let's Encrypt certificate, `client_max_body_size 40m;`, and set `TRUST_PROXY=1` in `.env`.

**Render / Railway / Fly.io**: root directory = repo root, build `cd backend && npm ci --omit=dev`, start `node backend/server.js`, set env vars from `.env.example` in the dashboard, `HOST=0.0.0.0`, `TRUST_PROXY=1`.

**Static hosting for the frontend + separate API**: allowed, but then set `CORS_ORIGINS=https://your-frontend` and change the `fetch('/api/...')` calls in `script.js` to your API URL (and relax the CSP `connect-src` accordingly).

The job store is in memory — run a single instance, or replace `jobs.js` with Redis if you scale out.

## 8. Troubleshooting

* **“Microphone permission denied”** — allow the mic in the address-bar lock menu; use `localhost`/HTTPS.
* **Mode B disabled** — read the banner; run `curl localhost:3000/api/voice/status` to see what is missing.
* **`conversion_failed`** — check the server console (provider detail is logged there, never audio).
* **Can't decode a file** — convert to WAV/MP3; codec support depends on the browser.

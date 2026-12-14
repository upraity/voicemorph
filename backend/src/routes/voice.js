'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { upload, sniffAudio, safeUnlink } = require('../upload');
const { createJob, getJob, removeJob, activeCount } = require('../jobs');
const { getProvider } = require('../providers');

const router = express.Router();
const QUALITIES = new Set(['fast', 'balanced', 'high']);
const ID_RE = /^[0-9a-f-]{36}$/;

const limiter = rateLimit({
  windowMs: config.rateLimitWindowMinutes * 60_000,
  limit: config.rateLimitMax,
  standardHeaders: true, legacyHeaders: false,
  message: { status: 'error', error: { code: 'rate_limited', message: 'Too many conversions. Please wait a few minutes and try again.' } }
});

const fail = (res, http, code, message, extra = {}) => res.status(http).json({ status: 'error', error: { code, message, ...extra } });

router.get('/status', (_req, res) => {
  const p = getProvider();
  res.json({
    configured: p.configured, provider: p.name, missing: p.configured ? [] : p.missing,
    maxUploadMb: config.maxUploadMb, jobTtlSeconds: config.jobTtlSeconds
  });
});

router.post('/convert', limiter, (req, res, next) => upload(req, res, err => err ? next(err) : handle(req, res).catch(next)));

async function handle(req, res) {
  const src = req.files?.source?.[0], ref = req.files?.reference?.[0];
  const uploaded = [src?.path, ref?.path];
  const cleanup = () => Promise.all(uploaded.map(safeUnlink));
  try {
    const provider = getProvider();
    if (!provider.configured) {
      await cleanup();
      return fail(res, 501, 'ai_not_configured',
        'AI voice conversion is not configured on this server. No conversion was performed.', { missing: provider.missing });
    }
    if (req.body?.consent !== 'true') {
      await cleanup();
      return fail(res, 400, 'consent_required', 'You must confirm you own or have permission to use the reference voice.');
    }
    if (!src || !ref) { await cleanup(); return fail(res, 400, 'missing_files', 'Both a source recording and a reference voice are required.'); }
    const [srcType, refType] = await Promise.all([sniffAudio(src.path), sniffAudio(ref.path)]);
    if (!srcType || !refType) {
      await cleanup();
      return fail(res, 415, 'invalid_audio', 'One of the files is not a supported audio format (MP3, WAV, M4A, OGG or WebM).');
    }
    if (activeCount() >= config.maxConcurrentJobs) { await cleanup(); return fail(res, 429, 'busy', 'The server is busy. Please try again in a minute.'); }

    let settings = {};
    try { settings = JSON.parse(req.body?.settings || '{}'); } catch { /* ignore, defaults below */ }
    const clean = {
      pitchShift: Math.max(-12, Math.min(12, Math.round(Number(settings.pitchShift) || 0))),
      quality: QUALITIES.has(settings.quality) ? settings.quality : 'balanced'
    };

    const job = createJob();
    res.status(202).json({ status: 'queued', jobId: job.id });

    // Runs after the response: poll /jobs/:id for progress.
    (async () => {
      job.status = 'processing'; job.stage = 'Starting';
      try {
        const out = await provider.convert({
          source: { path: src.path, ...srcType }, reference: { path: ref.path, ...refType },
          settings: clean, signal: job.abort.signal, onStatus: s => { job.stage = s; }
        });
        const ext = out.mime.includes('wav') ? 'wav' : out.mime.includes('ogg') ? 'ogg' : out.mime.includes('mp4') ? 'm4a' : 'mp3';
        job.resultPath = path.join(config.tmpDir, crypto.randomBytes(18).toString('hex') + '.' + ext);
        await fs.promises.writeFile(job.resultPath, out.buffer, { mode: 0o600 });
        job.resultMime = out.mime; job.status = 'succeeded'; job.stage = 'Done';
      } catch (err) {
        if (job.abort.signal.aborted || err.name === 'AbortError') { job.status = 'canceled'; job.stage = 'Canceled'; }
        else {
          console.error(`[job ${job.id}] failed:`, err.detail || err.message); // never logs audio content
          job.status = 'failed'; job.stage = 'Failed';
          job.error = { code: 'conversion_failed', message: err.publicMessage || 'Voice conversion failed. Please try again.' };
        }
      } finally {
        job.finishedAt = Date.now();
        await cleanup(); // uploaded source + reference are deleted as soon as processing ends
      }
    })();
  } catch (e) { await cleanup(); throw e; }
}

router.get('/jobs/:id', (req, res) => {
  const job = ID_RE.test(req.params.id) && getJob(req.params.id);
  if (!job) return fail(res, 404, 'not_found', 'Job not found or already expired.');
  res.set('Cache-Control', 'no-store').json({
    status: job.status, stage: job.stage, elapsedMs: (job.finishedAt || Date.now()) - job.createdAt,
    error: job.error, resultUrl: job.status === 'succeeded' ? `/api/voice/jobs/${job.id}/result` : null
  });
});

// Single-use download: the converted file is deleted as soon as it has been sent.
router.get('/jobs/:id/result', (req, res) => {
  const job = ID_RE.test(req.params.id) && getJob(req.params.id);
  if (!job) return fail(res, 404, 'not_found', 'Result not found or already downloaded.');
  if (job.status !== 'succeeded' || !job.resultPath) return fail(res, 409, 'not_ready', 'The result is not ready.');
  res.set({ 'Content-Type': job.resultMime, 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="voicemorph-result"' });
  const stream = fs.createReadStream(job.resultPath);
  stream.on('error', () => res.destroy());
  res.on('finish', () => removeJob(job.id));
  stream.pipe(res);
});

router.delete('/jobs/:id', async (req, res) => {
  if (!ID_RE.test(req.params.id) || !getJob(req.params.id)) return fail(res, 404, 'not_found', 'Job not found.');
  await removeJob(req.params.id);
  res.json({ status: 'canceled' });
});

module.exports = router;

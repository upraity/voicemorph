'use strict';
const fs = require('fs');
const config = require('../config');
const { ProviderError, sleep, readAudioResponse } = require('./errors');

const API = 'https://api.replicate.com/v1';
const cfg = config.replicate;

function missing() {
  const m = [];
  if (!cfg.token) m.push('REPLICATE_API_TOKEN');
  if (!cfg.version && !cfg.model) m.push('REPLICATE_MODEL_VERSION or REPLICATE_MODEL');
  if (!cfg.sourceField) m.push('REPLICATE_SOURCE_FIELD');
  if (!cfg.referenceField) m.push('REPLICATE_REFERENCE_FIELD');
  return m;
}

async function api(path, opts = {}, signal) {
  const res = await fetch(API + path, { ...opts, signal, headers: { Authorization: `Bearer ${cfg.token}`, ...(opts.headers || {}) } });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    const msg = res.status === 401 ? 'The AI provider rejected the server credentials.'
      : res.status === 402 ? 'The AI provider account has no available credit.'
      : res.status === 429 ? 'The AI provider is rate-limiting requests. Try again shortly.'
      : 'The AI provider returned an error.';
    throw new ProviderError(msg, `Replicate ${res.status}: ${detail}`);
  }
  return res.json();
}

async function uploadFile(filePath, name, mime, signal) {
  const fd = new FormData();
  fd.append('content', new Blob([await fs.promises.readFile(filePath)], { type: mime }), name);
  return api('/files', { method: 'POST', body: fd }, signal);
}

function pickUrl(output) {
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.find(x => typeof x === 'string');
  if (output && typeof output === 'object') return Object.values(output).find(x => typeof x === 'string' && /^https?:/.test(x));
  return undefined;
}

async function convert({ source, reference, settings, signal, onStatus }) {
  const uploaded = [];
  let prediction;
  try {
    onStatus('Sending audio to the AI provider');
    const [src, ref] = await Promise.all([
      uploadFile(source.path, 'source.' + source.ext, source.mime, signal),
      uploadFile(reference.path, 'reference.' + reference.ext, reference.mime, signal)
    ]);
    uploaded.push(src, ref);

    const input = { ...cfg.extraInput, [cfg.sourceField]: src.urls.get, [cfg.referenceField]: ref.urls.get };
    if (cfg.pitchField) input[cfg.pitchField] = settings.pitchShift;
    if (cfg.qualityField) input[cfg.qualityField] = settings.quality;

    onStatus('AI model is converting your voice');
    const body = cfg.version ? { version: cfg.version, input } : { input };
    prediction = await api(cfg.version ? '/predictions' : `/models/${cfg.model}/predictions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }, signal);

    const deadline = Date.now() + config.providerTimeoutSeconds * 1000;
    while (!['succeeded', 'failed', 'canceled'].includes(prediction.status)) {
      if (Date.now() > deadline) throw new ProviderError('The AI model took too long to respond.');
      await sleep(1500, signal);
      prediction = await api(`/predictions/${prediction.id}`, {}, signal);
      onStatus(prediction.status === 'starting' ? 'Model is starting up (first run can take a while)' : 'AI model is converting your voice');
    }
    if (prediction.status !== 'succeeded') {
      throw new ProviderError('The AI model could not convert this audio.', String(prediction.error || prediction.status).slice(0, 300));
    }
    const url = pickUrl(prediction.output);
    if (!url) throw new ProviderError('The AI model did not return any audio.');
    onStatus('Downloading the converted audio');
    return await readAudioResponse(await fetch(url, { signal }));
  } catch (err) {
    if (signal?.aborted && prediction?.id && !['succeeded', 'failed', 'canceled'].includes(prediction.status)) {
      api(`/predictions/${prediction.id}/cancel`, { method: 'POST' }).catch(() => {});
    }
    throw err;
  } finally {
    // Privacy: remove the inputs from the provider's file store (best effort).
    for (const f of uploaded) api(`/files/${f.id}`, { method: 'DELETE' }).catch(() => {});
  }
}

module.exports = { name: 'replicate', missing, convert };

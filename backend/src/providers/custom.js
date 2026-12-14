'use strict';
const fs = require('fs');
const config = require('../config');
const { ProviderError, readAudioResponse } = require('./errors');

const cfg = config.custom;
const missing = () => (cfg.url ? [] : ['CUSTOM_VC_URL']);

async function convert({ source, reference, settings, signal, onStatus }) {
  onStatus('Sending audio to your model server');
  const fd = new FormData();
  fd.append('source', new Blob([await fs.promises.readFile(source.path)], { type: source.mime }), 'source.' + source.ext);
  fd.append('reference', new Blob([await fs.promises.readFile(reference.path)], { type: reference.mime }), 'reference.' + reference.ext);
  fd.append('pitch_shift', String(settings.pitchShift));
  fd.append('quality', settings.quality);

  const sig = AbortSignal.any([signal, AbortSignal.timeout(config.providerTimeoutSeconds * 1000)]);
  onStatus('Your model server is converting the voice');
  let res;
  try {
    res = await fetch(cfg.url, { method: 'POST', body: fd, signal: sig, headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {} });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ProviderError('Could not reach the voice-conversion server.', String(e.message));
  }
  if (!res.ok) throw new ProviderError('The voice-conversion server returned an error.', `HTTP ${res.status}`);
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (type.includes('application/json')) {
    const j = await res.json().catch(() => ({}));
    if (typeof j.audio_url !== 'string' || !/^https?:\/\//.test(j.audio_url)) throw new ProviderError('The server did not return audio.');
    return readAudioResponse(await fetch(j.audio_url, { signal: sig }));
  }
  if (!type.startsWith('audio/')) throw new ProviderError('The server did not return audio.');
  return readAudioResponse(res);
}

module.exports = { name: 'custom', missing, convert };

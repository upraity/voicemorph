'use strict';
/** Error whose `publicMessage` is safe to show to end users. */
class ProviderError extends Error {
  constructor(publicMessage, detail) { super(publicMessage); this.publicMessage = publicMessage; this.detail = detail; }
}
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' })); }, { once: true });
});
const MAX_OUTPUT_BYTES = 60 * 1024 * 1024;
async function readAudioResponse(res) {
  if (!res.ok) throw new ProviderError('The AI service returned an error while delivering the result.', `HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_OUTPUT_BYTES) throw new ProviderError('The converted audio is too large.');
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > MAX_OUTPUT_BYTES) throw new ProviderError('The converted audio is too large.');
  let mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!mime.startsWith('audio/')) mime = buffer.toString('latin1', 0, 4) === 'RIFF' ? 'audio/wav' : 'audio/mpeg';
  return { buffer, mime };
}
module.exports = { ProviderError, sleep, readAudioResponse };

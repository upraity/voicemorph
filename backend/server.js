'use strict';
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const config = require('./src/config');
const voiceRoutes = require('./src/routes/voice');
const { getProvider } = require('./src/providers');

const ROOT = path.join(__dirname, '..');
const app = express();
if (config.trustProxy) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'], mediaSrc: ["'self'", 'blob:'], connectSrc: ["'self'"],
      objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'no-referrer' }
}));
// Microphone only for this origin; no camera / geolocation.
app.use((_req, res, next) => { res.set('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()'); next(); });
if (config.corsOrigins.length) app.use('/api', cors({ origin: config.corsOrigins }));
app.use(express.json({ limit: '10kb' }));

app.use('/api/voice', voiceRoutes);
app.use('/api', (_req, res) => res.status(404).json({ status: 'error', error: { code: 'not_found', message: 'Unknown API route.' } }));

// Explicit allow-list: never serve the project root (it contains backend/ and .env).
for (const f of ['style.css', 'script.js', 'audio-engine.js']) app.get('/' + f, (_req, res) => res.sendFile(path.join(ROOT, f)));
app.get('/', (_req, res) => res.sendFile(path.join(ROOT, 'index.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const map = {
    LIMIT_FILE_SIZE: [413, 'file_too_large', `File too large. Maximum size is ${config.maxUploadMb} MB.`],
    LIMIT_UNEXPECTED_FILE: [400, 'bad_upload', 'Unexpected upload field.'],
    LIMIT_FILE_COUNT: [400, 'bad_upload', 'Too many files.'],
    UNSUPPORTED_TYPE: [415, 'invalid_audio', 'Unsupported file type. Use MP3, WAV, M4A, OGG or WebM.']
  };
  const m = map[err.code];
  if (m) return res.status(m[0]).json({ status: 'error', error: { code: m[1], message: m[2] } });
  console.error('Unhandled error:', err.message);
  res.status(500).json({ status: 'error', error: { code: 'server_error', message: 'Something went wrong on the server.' } });
});

app.listen(config.port, config.host, () => {
  const p = getProvider();
  console.log(`VoiceMorph running at http://${config.host}:${config.port}`);
  console.log(p.configured
    ? `AI provider: ${p.name} (configured)`
    : `AI provider: NOT configured (${p.name}) — missing: ${p.missing.join(', ')}. Presets work; Reference mode will answer HTTP 501.`);
});

'use strict';
const path = require('path');
const os = require('os');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const str = v => (v || '').trim();
const json = (v, d) => { try { const o = JSON.parse(v || ''); return o && typeof o === 'object' ? o : d; } catch { return d; } };

const config = {
  port: num(process.env.PORT, 3000),
  host: str(process.env.HOST) || '127.0.0.1',
  trustProxy: process.env.TRUST_PROXY === '1',
  corsOrigins: str(process.env.CORS_ORIGINS).split(',').map(s => s.trim()).filter(Boolean),
  maxUploadMb: num(process.env.MAX_UPLOAD_MB, 15),
  maxConcurrentJobs: num(process.env.MAX_CONCURRENT_JOBS, 2),
  jobTtlSeconds: num(process.env.JOB_TTL_SECONDS, 600),
  providerTimeoutSeconds: num(process.env.PROVIDER_TIMEOUT_SECONDS, 300),
  rateLimitMax: num(process.env.RATE_LIMIT_MAX, 10),
  rateLimitWindowMinutes: num(process.env.RATE_LIMIT_WINDOW_MINUTES, 15),
  tmpDir: path.join(os.tmpdir(), 'voicemorph'),
  provider: (str(process.env.AI_PROVIDER) || 'none').toLowerCase(),
  replicate: {
    token: str(process.env.REPLICATE_API_TOKEN),
    version: str(process.env.REPLICATE_MODEL_VERSION),
    model: str(process.env.REPLICATE_MODEL),
    sourceField: str(process.env.REPLICATE_SOURCE_FIELD),
    referenceField: str(process.env.REPLICATE_REFERENCE_FIELD),
    pitchField: str(process.env.REPLICATE_PITCH_FIELD),
    qualityField: str(process.env.REPLICATE_QUALITY_FIELD),
    extraInput: json(process.env.REPLICATE_EXTRA_INPUT, {})
  },
  custom: { url: str(process.env.CUSTOM_VC_URL), apiKey: str(process.env.CUSTOM_VC_API_KEY) }
};

module.exports = config;

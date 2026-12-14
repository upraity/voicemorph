'use strict';
const config = require('../config');

/**
 * Returns the active provider descriptor:
 *   { name, configured, missing: string[], convert(ctx) }
 * With AI_PROVIDER=none (or incomplete credentials) `configured` is false and
 * the API answers HTTP 501 — it NEVER returns the original audio as a "result".
 */
function getProvider() {
  let impl = null;
  if (config.provider === 'replicate') impl = require('./replicate');
  else if (config.provider === 'custom') impl = require('./custom');
  if (!impl) return { name: 'none', configured: false, missing: ['AI_PROVIDER'], convert: null };
  const missing = impl.missing();
  return { name: impl.name, configured: missing.length === 0, missing, convert: impl.convert };
}
module.exports = { getProvider };

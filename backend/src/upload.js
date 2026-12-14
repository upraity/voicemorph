'use strict';
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const config = require('./config');

fs.mkdirSync(config.tmpDir, { recursive: true, mode: 0o700 });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, config.tmpDir),
  // Random names: the client-supplied filename is never used on disk.
  filename: (_req, _file, cb) => cb(null, crypto.randomBytes(18).toString('hex') + '.upload')
});

const OK_MIME = /^(audio\/|video\/webm$|video\/mp4$|application\/octet-stream$)/i;

const upload = multer({
  storage,
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 2, fields: 10, fieldSize: 4096 },
  fileFilter: (_req, file, cb) => OK_MIME.test(file.mimetype)
    ? cb(null, true)
    : cb(Object.assign(new Error('Unsupported file type'), { code: 'UNSUPPORTED_TYPE' }))
}).fields([{ name: 'source', maxCount: 1 }, { name: 'reference', maxCount: 1 }]);

/** Checks real file signature (magic bytes), not just the declared MIME type. */
async function sniffAudio(filePath) {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const b = Buffer.alloc(16);
    const { bytesRead } = await fh.read(b, 0, 16, 0);
    if (bytesRead < 12) return null;
    const s = (o, n) => b.toString('latin1', o, o + n);
    if (s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE') return { ext: 'wav', mime: 'audio/wav' };
    if (s(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { ext: 'mp3', mime: 'audio/mpeg' };
    if (s(0, 4) === 'OggS') return { ext: 'ogg', mime: 'audio/ogg' };
    if (s(4, 4) === 'ftyp') return { ext: 'm4a', mime: 'audio/mp4' };
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: 'webm', mime: 'audio/webm' };
    if (s(0, 4) === 'fLaC') return { ext: 'flac', mime: 'audio/flac' };
    return null;
  } finally { await fh.close(); }
}

const safeUnlink = p => p ? fs.promises.unlink(p).catch(() => {}) : Promise.resolve();

module.exports = { upload, sniffAudio, safeUnlink };

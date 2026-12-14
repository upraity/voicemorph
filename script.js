/* VoiceMorph — UI layer. DSP lives in audio-engine.js, AI conversion in /backend. */
(() => {
  'use strict';
  const E = window.VoiceEngine;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const ACCEPT_EXT = ['mp3', 'wav', 'm4a', 'mp4', 'aac', 'ogg', 'oga', 'opus', 'webm', 'weba'];
  const MAX_RECORD_S = 120;
  const MAX_PRESET_DURATION_S = 180;
  const sleep = (ms, signal) => new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    signal && signal.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('Cancelled', 'AbortError')); }, { once: true });
  });

  /* ───────── tiny helpers ───────── */
  const ICONS = {
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    play: '<path d="M7 4l13 8-13 8z" fill="currentColor"/>',
    pause: '<path d="M8 4v16M16 4v16" stroke-width="3.2"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
    reset: '<path d="M4 12a8 8 0 1 0 3-6.2M4 4v5h5"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6"/>',
    wand: '<path d="M5 19L17 7M14 4l1-2 1 2 2 1-2 1-1 2-1-2-2-1zM19 12l.7-1.4L21 10l-1.3-.6L19 8l-.7 1.4L17 10l1.3.6z"/>',
    deep: '<path d="M12 4v14M6 13l6 6 6-6"/>',
    bright: '<path d="M12 20V6M6 11l6-6 6 6"/>',
    child: '<circle cx="12" cy="9" r="4"/><path d="M5 21c0-4 3-6 7-6s7 2 7 6"/>',
    robot: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 17h6"/>',
    monster: '<path d="M3 19l2-13 4 5 3-8 3 8 4-5 2 13z"/>',
    alien: '<path d="M12 3c5 0 8 4 8 8 0 5-5 10-8 10S4 16 4 11c0-4 3-8 8-8z"/><path d="M8 11l2 1M16 11l-2 1"/>',
    cartoon: '<circle cx="12" cy="12" r="9"/><path d="M8 14c1.5 3 6.5 3 8 0M9 9h.01M15 9h.01"/>',
    radio: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M7 8L17 3M8 14h5M17 14h.01"/>',
    cinematic: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M8 5L6 9M14 5l-2 4M20 5l-2 4"/>',
    echo: '<path d="M4 12a8 8 0 0 1 16 0M7 12a5 5 0 0 1 10 0M10 12a2 2 0 0 1 4 0"/><path d="M12 12v6"/>'
  };
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  $$('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); el.style.display = 'inline-flex'; });

  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v; else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
    }
    kids.flat().forEach(c => el.append(c));
    return el;
  }
  const fmtTime = s => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';

  function toast(msg, type = 'ok') {
    const t = h('div', { class: 'toast ' + type, role: type === 'err' ? 'alert' : 'status' }); t.textContent = msg;
    $('#toasts').append(t); setTimeout(() => t.remove(), type === 'err' ? 6000 : 3500);
  }
  function setNotice(el, text, kind) {
    el.hidden = !text; el.textContent = text || '';
    el.className = 'notice' + (kind ? ' notice-' + kind : '');
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob), a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  /* ───────── AudioPlayer with waveform ───────── */
  const players = new Set();
  class AudioPlayer {
    constructor(mount) {
      this.audio = new Audio(); this.audio.preload = 'metadata';
      this.btn = h('button', { class: 'pl-btn', type: 'button', 'aria-label': 'Play', html: icon('play') });
      this.canvas = h('canvas', { class: 'wave', role: 'img', 'aria-label': 'Audio waveform. Click to seek.' });
      this.time = h('span', { class: 'pl-time' }, '0:00 / 0:00');
      this.root = h('div', { class: 'player empty' }, this.btn, this.canvas, this.time);
      mount.append(this.root);
      this.peaks = null; this.url = null; this.onError = null;
      this.btn.addEventListener('click', () => this.toggle());
      this.canvas.addEventListener('click', e => {
        const d = this.audio.duration; if (!isFinite(d)) return;
        const r = this.canvas.getBoundingClientRect(); this.audio.currentTime = ((e.clientX - r.left) / r.width) * d;
      });
      this.audio.addEventListener('timeupdate', () => this.draw());
      this.audio.addEventListener('loadedmetadata', () => this.draw());
      this.audio.addEventListener('play', () => { players.forEach(p => p !== this && p.pause()); this.setIcon(true); });
      this.audio.addEventListener('pause', () => this.setIcon(false));
      this.audio.addEventListener('ended', () => { this.setIcon(false); this.audio.currentTime = 0; this.draw(); });
      this.audio.addEventListener('error', () => { this.onError && this.onError(); });
      new ResizeObserver(() => this.draw()).observe(this.canvas);
      players.add(this); this.draw();
    }
    setIcon(playing) { this.btn.innerHTML = icon(playing ? 'pause' : 'play'); this.btn.setAttribute('aria-label', playing ? 'Pause' : 'Play'); }
    toggle() { this.audio.paused ? this.audio.play().catch(() => this.onError && this.onError()) : this.audio.pause(); }
    pause() { this.audio.pause(); }
    async load(blob, peaks) {
      this.clear();
      this.url = URL.createObjectURL(blob); this.audio.src = this.url; this.root.classList.remove('empty');
      this.peaks = peaks || null;
      if (!peaks) { try { this.peaks = E.peaks(await E.decode(blob), 240); } catch { this.peaks = null; } }
      this.draw();
    }
    clear() {
      this.audio.pause(); if (this.url) URL.revokeObjectURL(this.url);
      this.url = null; this.peaks = null; this.audio.removeAttribute('src'); this.audio.load();
      this.root.classList.add('empty'); this.time.textContent = '0:00 / 0:00'; this.draw();
    }
    draw() {
      const c = this.canvas, dpr = window.devicePixelRatio || 1, w = c.clientWidth, hgt = c.clientHeight;
      if (!w) return;
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hgt * dpr); }
      const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hgt);
      const d = this.audio.duration, prog = isFinite(d) && d > 0 ? this.audio.currentTime / d : 0;
      const n = Math.max(20, Math.floor(w / 4)), bw = w / n, mid = hgt / 2;
      const grad = g.createLinearGradient(0, 0, w, 0); grad.addColorStop(0, '#8b5cf6'); grad.addColorStop(1, '#22d3ee');
      for (let i = 0; i < n; i++) {
        const v = this.peaks ? this.peaks[Math.min(this.peaks.length - 1, Math.floor((i / n) * this.peaks.length))] : 0.08;
        const bh = Math.max(2, v * (hgt - 6));
        g.fillStyle = i / n <= prog ? grad : 'rgba(255,255,255,.22)';
        g.beginPath(); g.roundRect ? g.roundRect(i * bw + 0.5, mid - bh / 2, Math.max(1.5, bw - 2), bh, 2) : g.rect(i * bw + 0.5, mid - bh / 2, Math.max(1.5, bw - 2), bh); g.fill();
      }
      this.time.textContent = `${fmtTime(this.audio.currentTime)} / ${fmtTime(isFinite(d) ? d : 0)}`;
    }
  }

  /* ───────── VoiceInput: record / upload / validate / preview ───────── */
  class VoiceInput {
    constructor(mount, { onChange, maxMb = 15, hint = '' }) {
      this.onChange = onChange; this.maxMb = maxMb; this.blob = null; this.name = ''; this.bufferPromise = null; this.recording = false;
      this.btnRec = h('button', { class: 'btn btn-ghost btn-rec', type: 'button', html: icon('mic') + '<span>Record</span>' });
      this.btnUp = h('button', { class: 'btn btn-ghost', type: 'button', html: icon('upload') + '<span>Upload audio</span>' });
      this.btnRm = h('button', { class: 'btn btn-danger btn-small', type: 'button', hidden: '', html: icon('trash') + '<span>Remove</span>' });
      this.file = h('input', { type: 'file', accept: 'audio/*,.mp3,.wav,.m4a,.ogg,.webm,.opus,.aac', hidden: '' });
      this.timer = h('span', { class: 'rec-time' }, '0:00');
      this.meter = h('canvas', { class: 'meter', 'aria-hidden': 'true' });
      this.recRow = h('div', { class: 'vi-rec', hidden: '' }, h('span', { class: 'rec-dot' }), this.timer, this.meter);
      this.hintEl = h('p', { class: 'vi-hint' }, hint);
      this.err = h('p', { class: 'vi-error', role: 'alert', hidden: '' });
      this.info = h('div', { class: 'vi-file', hidden: '' });
      this.playerMount = h('div');
      this.root = h('div', { class: 'vi' }, h('div', { class: 'vi-actions' }, this.btnRec, this.btnUp, this.btnRm, this.file),
        this.recRow, this.hintEl, this.err, this.info, this.playerMount);
      mount.append(this.root);
      this.player = new AudioPlayer(this.playerMount);
      this.player.onError = () => this.showError('Your browser could not play this audio. The file may use an unsupported codec — try MP3, WAV or M4A.');
      this.updateHint();

      this.btnRec.addEventListener('click', () => this.recording ? this.stopRecording() : this.startRecording());
      this.btnUp.addEventListener('click', () => this.file.click());
      this.btnRm.addEventListener('click', () => this.clear());
      this.file.addEventListener('change', () => { if (this.file.files[0]) this.setFile(this.file.files[0], this.file.files[0].name); this.file.value = ''; });
      ['dragenter', 'dragover'].forEach(ev => this.root.addEventListener(ev, e => { e.preventDefault(); this.root.classList.add('drag'); }));
      ['dragleave', 'drop'].forEach(ev => this.root.addEventListener(ev, e => { e.preventDefault(); this.root.classList.remove('drag'); }));
      this.root.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) this.setFile(f, f.name); });
    }
    updateHint() { this.hintEl.textContent = `MP3, WAV, M4A, OGG or WebM · up to ${this.maxMb} MB · or drop a file here`; }
    setMax(mb) { this.maxMb = mb; this.updateHint(); }
    showError(msg) { this.err.hidden = !msg; this.err.textContent = msg || ''; }
    get has() { return !!this.blob; }
    getBuffer() { return this.bufferPromise || (this.bufferPromise = E.decode(this.blob)); }

    validate(file) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const okType = file.type.startsWith('audio/') || file.type === 'video/webm' || file.type === 'video/mp4';
      if (!okType && !ACCEPT_EXT.includes(ext)) return 'Unsupported file type. Please use MP3, WAV, M4A, OGG or WebM.';
      if (!file.size) return 'This file is empty.';
      if (file.size > this.maxMb * 1048576) return `File is too large (${fmtSize(file.size)}). Maximum size is ${this.maxMb} MB.`;
      return '';
    }
    async setFile(blob, name) {
      this.showError('');
      const problem = this.validate(blob);
      if (problem) { this.showError(problem); toast(problem, 'err'); return; }
      this.blob = blob; this.name = name; this.bufferPromise = null;
      await this.player.load(blob);
      this.info.hidden = false; this.info.replaceChildren(h('b', {}, name), `· ${fmtSize(blob.size)}`);
      this.btnRm.hidden = false; this.btnUp.querySelector('span').textContent = 'Replace audio';
      this.onChange && this.onChange();
    }
    clear() {
      if (this.recording) this.stopRecording(true);
      this.blob = null; this.name = ''; this.bufferPromise = null; this.player.clear();
      this.info.hidden = true; this.btnRm.hidden = true; this.btnUp.querySelector('span').textContent = 'Upload audio';
      this.showError(''); this.onChange && this.onChange();
    }

    async startRecording() {
      this.showError('');
      if (!window.isSecureContext) return this.showError('Microphone access needs a secure connection (HTTPS or http://localhost). Open the app via localhost or deploy it with HTTPS.');
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return this.showError('Recording is not supported in this browser. Please upload an audio file instead, or use a recent Chrome, Edge, Firefox or Safari.');
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
      catch (e) {
        const map = {
          NotAllowedError: 'Microphone permission was denied. Click the lock icon in your address bar, allow the microphone for this site, then try again.',
          PermissionDeniedError: 'Microphone permission was denied. Allow the microphone for this site in your browser settings and try again.',
          NotFoundError: 'No microphone was found. Connect a microphone or upload an audio file instead.',
          NotReadableError: 'Your microphone is being used by another app or tab. Close it and try again.',
          OverconstrainedError: 'The selected microphone does not support the required settings.',
          SecurityError: 'The browser blocked microphone access for security reasons (HTTPS required).'
        };
        return this.showError(map[e.name] || `Could not start the microphone (${e.name || 'error'}).`);
      }
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'].find(t => MediaRecorder.isTypeSupported(t));
      try { this.rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); }
      catch { stream.getTracks().forEach(t => t.stop()); return this.showError('This browser cannot record audio in a supported format. Please upload a file instead.'); }
      this.stream = stream; this.chunks = []; this.cancelled = false;
      this.rec.ondataavailable = e => e.data.size && this.chunks.push(e.data);
      this.rec.onstop = () => {
        this.stopMeter(); stream.getTracks().forEach(t => t.stop());
        if (this.cancelled || !this.chunks.length) return;
        const type = this.rec.mimeType || mime || 'audio/webm', ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(this.chunks, { type });
        this.setFile(Object.assign(blob, { name: `recording.${ext}` }), `recording-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.${ext}`);
      };
      this.rec.start(250); this.recording = true; this.t0 = Date.now();
      this.btnRec.classList.add('recording'); this.btnRec.innerHTML = icon('stop') + '<span>Stop</span>';
      this.btnUp.disabled = true; this.recRow.hidden = false; this.timer.textContent = '0:00';
      this.tick = setInterval(() => {
        const s = (Date.now() - this.t0) / 1000; this.timer.textContent = fmtTime(s);
        if (s >= MAX_RECORD_S) { this.stopRecording(); toast(`Recording stopped at the ${MAX_RECORD_S / 60}-minute limit.`); }
      }, 200);
      this.startMeter(stream);
    }
    stopRecording(cancel = false) {
      if (!this.recording) return;
      this.cancelled = cancel; this.recording = false; clearInterval(this.tick);
      this.btnRec.classList.remove('recording'); this.btnRec.innerHTML = icon('mic') + '<span>Record</span>';
      this.btnUp.disabled = false; this.recRow.hidden = true;
      if (this.rec.state !== 'inactive') this.rec.stop();
    }
    startMeter(stream) {
      try {
        const AC = window.AudioContext || window.webkitAudioContext; this.mctx = new AC();
        const an = this.mctx.createAnalyser(); an.fftSize = 128; this.mctx.createMediaStreamSource(stream).connect(an);
        const data = new Uint8Array(an.frequencyBinCount), c = this.meter, g = c.getContext('2d');
        const loop = () => {
          this.raf = requestAnimationFrame(loop); an.getByteFrequencyData(data);
          const w = c.width = c.clientWidth * 2, hh = c.height = c.clientHeight * 2, n = 28, bw = w / n;
          g.clearRect(0, 0, w, hh); g.fillStyle = '#22d3ee';
          for (let i = 0; i < n; i++) { const v = data[Math.floor(i * data.length / n)] / 255, bh = Math.max(4, v * hh); g.fillRect(i * bw + 2, (hh - bh) / 2, bw - 5, bh); }
        };
        loop();
      } catch { /* meter is cosmetic */ }
    }
    stopMeter() { cancelAnimationFrame(this.raf); if (this.mctx) { this.mctx.close().catch(() => {}); this.mctx = null; } }
  }

  /* ───────── state + mode switching ───────── */
  const state = {
    mode: 'preset', presetId: null, params: { ...E.NEUTRAL },
    ai: { reachable: null, configured: false, provider: 'none', missing: [] },
    resultA: null, resultB: null, ctrlA: null, ctrlB: null, jobId: null
  };

  function setMode(mode, scroll) {
    state.mode = mode; players.forEach(p => p.pause());
    $$('.mode-card').forEach(b => { const on = b.dataset.mode === mode; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on); });
    $('#panel-preset').hidden = mode !== 'preset'; $('#panel-reference').hidden = mode !== 'reference';
    if (scroll) $('#workspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $$('.mode-card').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode, true)));
  $$('[data-go-mode]').forEach(a => a.addEventListener('click', () => setMode(a.dataset.goMode)));

  /* ───────── MODE A: presets ───────── */
  const inPreset = new VoiceInput($('#inPreset'), { onChange: () => { refreshA(); if (inPreset.has && state.presetId) previewVoice(); } });
  const plOrigA = new AudioPlayer($('#plOrigA')), plOutA = new AudioPlayer($('#plOutA'));
  const SLIDERS = {
    pitch: { fmt: v => `${v > 0 ? '+' : ''}${v} st`, min: -12, max: 12 }, speed: { fmt: v => `${v.toFixed(2)}×`, min: 0.5, max: 2 },
    echo: { fmt: v => `${v}%`, min: 0, max: 100 }, reverb: { fmt: v => `${v}%`, min: 0, max: 100 }, intensity: { fmt: v => `${v}%`, min: 0, max: 100 }
  };
  const fill = (el, min, max) => el.style.setProperty('--p', `${((el.value - min) / (max - min)) * 100}%`);
  function renderSliders() {
    for (const [k, cfg] of Object.entries(SLIDERS)) {
      const el = $('#sl-' + k); el.value = state.params[k]; $('#val-' + k).textContent = cfg.fmt(Number(el.value)); fill(el, cfg.min, cfg.max);
    }
  }
  for (const [k, cfg] of Object.entries(SLIDERS)) {
    const el = $('#sl-' + k);
    el.addEventListener('input', e => { state.params[k] = Number(e.target.value); $('#val-' + k).textContent = cfg.fmt(state.params[k]); fill(e.target, cfg.min, cfg.max); });
    el.addEventListener('change', () => previewVoice());
  }
  const grid = $('#presetGrid');
  E.PRESETS.forEach(p => {
    const b = h('button', { class: 'preset', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-id': p.id, html: `${icon(p.id)}<b>${p.label}</b><small>${p.desc}</small><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>` });
    b.addEventListener('click', () => { if (state.presetId === p.id && prev.audio) stopPreview(); else selectPreset(p.id); }); grid.append(b);
  });
  grid.addEventListener('keydown', e => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const i = E.PRESETS.findIndex(p => p.id === state.presetId), d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
    const next = E.PRESETS[(i + d + E.PRESETS.length) % E.PRESETS.length]; selectPreset(next.id); $(`[data-id="${next.id}"]`, grid).focus(); e.preventDefault();
  });
  function selectPreset(id) {
    state.presetId = id; state.params = { ...E.PRESETS.find(p => p.id === id).defaults };
    $$('.preset', grid).forEach(b => b.setAttribute('aria-checked', b.dataset.id === id));
    renderSliders(); refreshA(); previewVoice();
  }
  $('#btnReset').addEventListener('click', () => {
    state.params = state.presetId ? { ...E.PRESETS.find(p => p.id === state.presetId).defaults } : { ...E.NEUTRAL };
    renderSliders(); toast('Settings reset' + (state.presetId ? ' to the preset defaults.' : '.')); previewVoice();
  });
  renderSliders();

  /* ── live preview: hear the selected preset (on your voice, or the built-in demo voice) ── */
  const prev = { audio: null, token: 0, cache: new Map() };
  const prevHandle = { pause() { stopPreview(); } };
  players.add(prevHandle);
  const setPreviewBtn = playing => {
    const b = $('#btnPreview'); b.disabled = !state.presetId || !E.supported();
    b.innerHTML = icon(playing ? 'stop' : 'play') + `<span>${playing ? 'Stop preview' : 'Play preview'}</span>`;
    $('#btnPreviewTune').disabled = b.disabled;
  };
  const setInfo = t => { $('#previewInfo').textContent = t; };
  function stopPreview() {
    prev.token++; if (prev.audio) { prev.audio.pause(); prev.audio = null; }
    $$('.preset', grid).forEach(b => b.classList.remove('playing')); setPreviewBtn(false);
  }
  function sourceLabel() { return inPreset.has ? 'your voice' : 'the built-in demo voice'; }
  async function previewVoice() {
    if (!state.presetId || !E.supported()) return;
    const id = state.presetId, label = E.PRESETS.find(p => p.id === id).label, mine = ++prev.token;
    if (prev.audio) { prev.audio.pause(); prev.audio = null; }
    $$('.preset', grid).forEach(b => b.classList.remove('playing'));
    setInfo(`Rendering ${label} on ${sourceLabel()}…`);
    try {
      let src, key;
      if (inPreset.has) { src = E.clip(await inPreset.getBuffer(), 5); key = `u:${inPreset.name}:${inPreset.blob.size}`; }
      else { src = await E.demoVoice(); key = 'demo'; }
      const ck = key + JSON.stringify([id, state.params]);
      let url = prev.cache.get(ck);
      if (!url) {
        const out = await E.processPreset(src, id, { ...state.params });
        url = URL.createObjectURL(out.blob); prev.cache.set(ck, url);
        if (prev.cache.size > 30) { const k = prev.cache.keys().next().value; URL.revokeObjectURL(prev.cache.get(k)); prev.cache.delete(k); }
      }
      if (mine !== prev.token) return; // user clicked something else meanwhile
      players.forEach(p => p.pause && p !== prevHandle && p.pause());
      const a = new Audio(url); prev.audio = a;
      a.addEventListener('ended', () => { if (prev.audio === a) { prev.audio = null; stopPreviewUi(); } });
      await a.play();
      $$('.preset', grid).forEach(b => b.classList.toggle('playing', b.dataset.id === id)); setPreviewBtn(true);
      setInfo(`Playing ${label} on ${sourceLabel()}.` + (inPreset.has ? '' : ' Record or upload your own audio to hear it on your voice.'));
    } catch (e) {
      if (mine === prev.token) { stopPreviewUi(); setInfo('Preview failed: ' + (e.message || e.name)); }
    }
  }
  function stopPreviewUi() { $$('.preset', grid).forEach(b => b.classList.remove('playing')); setPreviewBtn(false); setInfo(state.presetId ? `Preview finished. Press play to hear it again, or tweak the sliders.` : 'Pick a voice to hear a preview.'); }
  $('#btnPreview').addEventListener('click', () => (prev.audio ? (stopPreview(), stopPreviewUi()) : previewVoice()));
  $('#btnPreviewTune').addEventListener('click', previewVoice);
  setPreviewBtn(false);

  function refreshA() {
    const busy = !!state.ctrlA, ok = E.supported() && state.presetId && inPreset.has && !busy;
    $('#btnConvertA').disabled = !ok;
    $('#hintA').textContent = !E.supported() ? 'Audio processing is not supported in this browser.'
      : !state.presetId ? 'Select a preset to continue.' : !inPreset.has ? 'Record or upload your voice to continue.' : 'Ready — press Convert Voice.';
  }
  function setProgressA(f, stage) {
    const pct = Math.round(f * 100);
    $('#stageA').textContent = stage; $('#pctA').textContent = pct + '%';
    const bar = $('#progressA .bar'); bar.setAttribute('aria-valuenow', pct); bar.firstElementChild.style.width = pct + '%';
  }
  async function convertA() {
    if (state.ctrlA || !state.presetId || !inPreset.has) return;
    const ctrl = state.ctrlA = new AbortController();
    setNotice($('#msgA'), ''); $('#resultA').hidden = true; $('#progressA').hidden = false; $('#btnCancelA').hidden = false; refreshA(); setProgressA(0, 'Decoding audio');
    $('#btnConvertA').disabled = true;
    try {
      let buf;
      try { buf = await inPreset.getBuffer(); } catch { throw new Error('This audio could not be decoded by your browser. Try a WAV or MP3 file.'); }
      if (buf.duration > MAX_PRESET_DURATION_S) throw new Error(`Audio is too long for browser processing (max ${MAX_PRESET_DURATION_S / 60} minutes).`);
      const out = await E.processPreset(buf, state.presetId, { ...state.params }, { onProgress: setProgressA, signal: ctrl.signal });
      state.resultA = out;
      await Promise.all([plOrigA.load(inPreset.blob), plOutA.load(out.blob, out.peaks)]);
      $('#resultTagA').textContent = E.PRESETS.find(p => p.id === state.presetId).label;
      $('#resultA').hidden = false; $('#resultA').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      setNotice($('#msgA'), `Done — ${fmtTime(out.duration)} of processed audio ready (playing now).`, 'ok'); toast('Voice converted!');
      stopPreview(); plOutA.audio.play().catch(() => {});
    } catch (e) {
      if (e.name === 'AbortError') setNotice($('#msgA'), 'Conversion cancelled.', 'warn');
      else { setNotice($('#msgA'), e.message || 'Processing failed.', 'err'); toast(e.message || 'Processing failed.', 'err'); }
    } finally { state.ctrlA = null; $('#progressA').hidden = true; $('#btnCancelA').hidden = true; refreshA(); }
  }
  $('#btnConvertA').addEventListener('click', convertA);
  $('#btnRetryA').addEventListener('click', convertA);
  $('#btnCancelA').addEventListener('click', () => state.ctrlA && state.ctrlA.abort());
  $('#btnDownloadA').addEventListener('click', () => state.resultA && download(state.resultA.blob, `voicemorph-${state.presetId}.wav`));

  /* ───────── MODE B: reference conversion (real backend) ───────── */
  const inRef = new VoiceInput($('#inRef'), { onChange: refreshB });
  const inSrc = new VoiceInput($('#inSrc'), { onChange: refreshB });
  const plOrigB = new AudioPlayer($('#plOrigB')), plOutB = new AudioPlayer($('#plOutB'));
  $('#consent').addEventListener('change', refreshB);
  $('#sl-bpitch').addEventListener('input', e => { $('#val-bpitch').textContent = `${e.target.value > 0 ? '+' : ''}${e.target.value} st`; fill(e.target, -12, 12); });
  fill($('#sl-bpitch'), -12, 12);

  async function loadStatus() {
    try {
      const r = await fetch('/api/voice/status', { cache: 'no-store' });
      if (!r.ok) throw new Error('bad status');
      Object.assign(state.ai, await r.json(), { reachable: true });
      [inPreset, inRef, inSrc].forEach(v => v.setMax(state.ai.maxUploadMb || 15));
    } catch { state.ai.reachable = false; state.ai.configured = false; }
    const b = $('#aiBanner');
    if (!state.ai.reachable) setNotice(b, 'The VoiceMorph backend is not reachable. Reference Voice Conversion requires the Node server (run "npm start" in /backend and open the app from it). Preset mode still works.', 'warn');
    else if (!state.ai.configured) setNotice(b, `AI voice conversion is not configured on this server (missing: ${state.ai.missing.join(', ') || 'AI_PROVIDER'}). This feature requires backend integration — see the README. Nothing will be converted until it is set up.`, 'warn');
    else setNotice(b, `AI backend ready · provider: ${state.ai.provider}. Your audio is sent to the server for conversion and deleted afterwards.`, 'ok');
    refreshB();
  }
  function refreshB() {
    const busy = !!state.ctrlB;
    const need = !state.ai.reachable ? 'The AI backend is not reachable.' : !state.ai.configured ? 'AI conversion is not configured on the server.'
      : !inRef.has ? 'Upload a reference voice to continue.' : !$('#consent').checked ? 'Confirm you have permission to use the reference voice.'
      : !inSrc.has ? 'Record or upload your voice to continue.' : '';
    $('#btnConvertB').disabled = !!need || busy; $('#hintB').textContent = need || 'Ready — press Convert Voice.';
  }
  async function convertB() {
    if (state.ctrlB) return;
    if (!inRef.has || !inSrc.has || !$('#consent').checked || !state.ai.configured) return refreshB();
    const ctrl = state.ctrlB = new AbortController();
    setNotice($('#msgB'), ''); $('#retryB').hidden = true; $('#resultB').hidden = true; $('#progressB').hidden = false; $('#btnCancelB').hidden = false; $('#btnConvertB').disabled = true;
    const t0 = Date.now(), clock = setInterval(() => { $('#timeB').textContent = `${Math.floor((Date.now() - t0) / 1000)} s`; }, 500);
    $('#stageB').textContent = 'Uploading audio to the server'; state.jobId = null;
    try {
      const fd = new FormData();
      fd.append('source', inSrc.blob, inSrc.name); fd.append('reference', inRef.blob, inRef.name); fd.append('consent', 'true');
      fd.append('settings', JSON.stringify({ pitchShift: Number($('#sl-bpitch').value), quality: $('#selQuality').value }));
      const res = await fetch('/api/voice/convert', { method: 'POST', body: fd, signal: ctrl.signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { const err = new Error(data.error?.message || `Server error (${res.status}).`); err.code = data.error?.code; throw err; }
      state.jobId = data.jobId;
      for (;;) {
        await sleep(1500, ctrl.signal);
        const r = await fetch(`/api/voice/jobs/${data.jobId}`, { signal: ctrl.signal, cache: 'no-store' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error?.message || 'Lost track of the conversion job.');
        $('#stageB').textContent = j.stage || 'Processing';
        if (j.status === 'failed') throw new Error(j.error?.message || 'Voice conversion failed.');
        if (j.status === 'canceled') throw new DOMException('Cancelled', 'AbortError');
        if (j.status === 'succeeded') break;
      }
      $('#stageB').textContent = 'Fetching the converted audio';
      const out = await fetch(`/api/voice/jobs/${data.jobId}/result`, { signal: ctrl.signal });
      if (!out.ok) throw new Error('The converted audio could not be downloaded.');
      const blob = await out.blob(); state.jobId = null;
      const ext = blob.type.includes('wav') ? 'wav' : blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'mp3';
      state.resultB = { blob, ext };
      await Promise.all([plOrigB.load(inSrc.blob), plOutB.load(blob)]);
      $('#resultB').hidden = false; $('#resultB').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      setNotice($('#msgB'), 'Done — AI conversion finished.', 'ok'); toast('Voice converted by the AI model.');
    } catch (e) {
      if (e.name === 'AbortError') setNotice($('#msgB'), 'Conversion cancelled.', 'warn');
      else { setNotice($('#msgB'), e.message || 'Conversion failed.', 'err'); toast(e.message || 'Conversion failed.', 'err'); $('#retryB').hidden = false; }
      if (e.code === 'ai_not_configured') loadStatus();
    } finally {
      clearInterval(clock); state.ctrlB = null; $('#progressB').hidden = true; $('#btnCancelB').hidden = true; refreshB();
    }
  }
  $('#btnConvertB').addEventListener('click', convertB);
  $('#btnRetryB').addEventListener('click', convertB);
  $('#btnRetryErrB').addEventListener('click', convertB);
  $('#btnCancelB').addEventListener('click', () => {
    if (state.jobId) fetch(`/api/voice/jobs/${state.jobId}`, { method: 'DELETE', keepalive: true }).catch(() => {});
    state.ctrlB && state.ctrlB.abort();
  });
  $('#btnDownloadB').addEventListener('click', () => state.resultB && download(state.resultB.blob, `voicemorph-ai-converted.${state.resultB.ext}`));

  /* ───────── boot ───────── */
  const bars = $('.bars');
  for (let i = 0; i < 40; i++) { const b = h('i'); b.style.animationDelay = `${(i * 0.07).toFixed(2)}s`; b.style.animationDuration = `${(1 + (i % 7) * 0.12).toFixed(2)}s`; bars.append(b); }
  $('#year').textContent = new Date().getFullYear();
  if (!E.supported() || !window.fetch) {
    const n = $('#compatNotice'); n.hidden = false;
    n.textContent = 'Your browser does not support the Web Audio API. Please use a recent version of Chrome, Edge, Firefox or Safari.';
  }
  window.addEventListener('beforeunload', () => { if (state.jobId) fetch(`/api/voice/jobs/${state.jobId}`, { method: 'DELETE', keepalive: true }).catch(() => {}); });
  refreshA(); loadStatus();
})();

/* VoiceMorph audio engine — real DSP in the browser (no servers involved).
 *
 *  1. Pitch + speed: resampling + WSOLA time-stretch (pitch and tempo are independent)
 *  2. Layers: optional sub-octave copy (Deep, Monster, Cinematic) for real body/weight
 *  3. Character: per-preset Web Audio graph (EQ, ring-mod, comb, bit-crush, vibrato, flanger, tremolo, distortion…)
 *  4. Space: feedback echo + convolution reverb (generated impulse response)
 *  5. Mastering: silence trim, peak normalise, 16-bit PCM WAV export
 *  + demoVoice(): a built-in synthesized voice so every preset can be auditioned before you record anything
 */
(function (global) {
  'use strict';

  const AC = global.AudioContext || global.webkitAudioContext;
  const OAC = global.OfflineAudioContext || global.webkitOfflineAudioContext;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const yieldUI = () => new Promise(r => setTimeout(r, 0));
  const abortError = () => new DOMException('Cancelled', 'AbortError');
  const supported = () => !!(AC && OAC && global.Blob);

  /** defaults = values the sliders jump to when the preset is chosen */
  const PRESETS = [
    { id: 'deep',      label: 'Deep Male',          desc: 'Low, chesty, resonant',       defaults: { pitch: -7, speed: 0.97, echo: 0,  reverb: 8,  intensity: 85 } },
    { id: 'bright',    label: 'Female / Bright',    desc: 'Higher, brighter, lighter',   defaults: { pitch: 5,  speed: 1.02, echo: 0,  reverb: 8,  intensity: 85 } },
    { id: 'child',     label: 'Child Voice',        desc: 'Small, high and sweet',       defaults: { pitch: 9,  speed: 1.08, echo: 0,  reverb: 0,  intensity: 85 } },
    { id: 'robot',     label: 'Robot Voice',        desc: 'Metallic, buzzy, digital',    defaults: { pitch: -1, speed: 1,    echo: 10, reverb: 0,  intensity: 90 } },
    { id: 'monster',   label: 'Monster Voice',      desc: 'Huge, growling, distorted',   defaults: { pitch: -10, speed: 0.92, echo: 0, reverb: 18, intensity: 85 } },
    { id: 'alien',     label: 'Alien Voice',        desc: 'Warbling, swirling, eerie',   defaults: { pitch: 4,  speed: 1,    echo: 15, reverb: 22, intensity: 85 } },
    { id: 'cartoon',   label: 'Cartoon Voice',      desc: 'Nasal, bouncy, squeaky',      defaults: { pitch: 8,  speed: 1.12, echo: 0,  reverb: 0,  intensity: 85 } },
    { id: 'radio',     label: 'Radio / Podcast',    desc: 'Narrow-band broadcast sound', defaults: { pitch: 0,  speed: 1,    echo: 0,  reverb: 0,  intensity: 85 } },
    { id: 'cinematic', label: 'Cinematic Voice',    desc: 'Trailer-style, huge room',    defaults: { pitch: -3, speed: 0.95, echo: 0,  reverb: 55, intensity: 85 } },
    { id: 'echo',      label: 'Echo Voice',         desc: 'Long repeating echoes',       defaults: { pitch: 0,  speed: 1,    echo: 75, reverb: 20, intensity: 70 } }
  ];
  const NEUTRAL = { pitch: 0, speed: 1, echo: 0, reverb: 0, intensity: 70 };
  /** sub-octave layers: semis relative to the main pitch, gain scaled by intensity */
  const LAYERS = {
    deep: [{ semis: -12, gain: 0.55 }],
    monster: [{ semis: -12, gain: 0.8 }],
    cinematic: [{ semis: -12, gain: 0.3 }]
  };
  const LAYER_MAX_SECONDS = 90; // keeps memory/time reasonable on long files

  /* ───────────── decoding / helpers ───────────── */
  async function decode(blob) {
    if (!supported()) throw new Error('Web Audio API is not supported in this browser.');
    const data = await blob.arrayBuffer();
    const ctx = new OAC(1, 1, 44100);
    return new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(data, resolve, reject);
      if (p && p.catch) p.catch(reject);
    });
  }
  function toMono(buf) {
    const n = buf.length, ch = buf.numberOfChannels, out = new Float32Array(n);
    for (let c = 0; c < ch; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) out[i] += d[i] / ch; }
    return out;
  }
  /** first `seconds` of an AudioBuffer as a lightweight buffer-like object (used for previews) */
  function clip(buf, seconds) {
    const n = Math.min(buf.length, Math.floor(seconds * buf.sampleRate)), mono = toMono(buf).slice(0, n);
    return { sampleRate: buf.sampleRate, length: n, numberOfChannels: 1, duration: n / buf.sampleRate, getChannelData: () => mono };
  }
  function peaks(source, count) {
    const data = source instanceof Float32Array ? source : toMono(source);
    const out = new Float32Array(count), step = Math.max(1, Math.floor(data.length / count));
    let max = 1e-6;
    for (let i = 0; i < count; i++) {
      let m = 0; const s = i * step, e = Math.min(data.length, s + step);
      for (let j = s; j < e; j++) { const a = Math.abs(data[j]); if (a > m) m = a; }
      out[i] = m; if (m > max) max = m;
    }
    for (let i = 0; i < count; i++) out[i] /= max;
    return out;
  }

  /* ───────────── pitch + speed ───────────── */
  function resampleLinear(x, ratio) { // ratio > 1 → higher pitch, shorter
    const n = Math.floor((x.length - 1) / ratio), y = new Float32Array(n);
    for (let i = 0; i < n; i++) { const p = i * ratio, i0 = p | 0, f = p - i0; y[i] = x[i0] * (1 - f) + x[i0 + 1] * f; }
    return y;
  }
  /** WSOLA time-stretch. rate > 1 = faster/shorter. Keeps pitch unchanged. */
  async function wsola(x, rate, sr, onProgress, signal) {
    if (Math.abs(rate - 1) < 1e-3) return x;
    const N = 2 * Math.round(sr * 0.0225), Hs = N / 2, delta = Math.round(sr * 0.012);
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    const outLen = Math.ceil(x.length / rate) + N;
    const out = new Float32Array(outLen), norm = new Float32Array(outLen);
    const place = (pos, at) => { for (let i = 0; i < N; i++) { const v = x[pos + i] || 0; out[at + i] += v * win[i]; norm[at + i] += win[i]; } };
    place(0, 0);
    let prev = 0;
    const frames = Math.floor((outLen - N) / Hs);
    for (let k = 1; k < frames; k++) {
      const nominal = Math.round(k * Hs * rate);
      if (nominal >= x.length) break;
      const tmpl = prev + Hs;
      let best = clamp(nominal, 0, Math.max(0, x.length - N)), bestScore = -Infinity;
      if (tmpl + Hs < x.length) {
        const lo = Math.max(0, nominal - delta), hi = Math.min(x.length - N, nominal + delta);
        for (let s = lo; s <= hi; s += 2) {
          let acc = 0, en = 1e-9;
          for (let j = 0; j < Hs; j += 4) { const a = x[s + j], b = x[tmpl + j]; acc += a * b; en += a * a; }
          const score = acc / Math.sqrt(en);
          if (score > bestScore) { bestScore = score; best = s; }
        }
      }
      place(best, k * Hs);
      prev = best;
      if (k % 60 === 0) {
        if (signal && signal.aborted) throw abortError();
        onProgress && onProgress(k / frames);
        await yieldUI();
      }
    }
    const len = Math.round(x.length / rate), y = new Float32Array(len);
    for (let i = 0; i < len; i++) y[i] = norm[i] > 1e-3 ? out[i] / norm[i] : 0;
    return y;
  }
  async function pitchAndTempo(mono, sr, semitones, speed, onProgress, signal) {
    const r = Math.pow(2, semitones / 12);
    const shifted = Math.abs(r - 1) > 1e-4 ? resampleLinear(mono, r) : mono;
    return wsola(shifted, speed / r, sr, onProgress, signal); // net duration = original / speed
  }

  /* ───────────── effect building blocks ───────────── */
  const wrap = n => ({ input: n, output: n });
  function compose(parts) {
    for (let i = 0; i < parts.length - 1; i++) parts[i].output.connect(parts[i + 1].input);
    return { input: parts[0].input, output: parts[parts.length - 1].output };
  }
  const curveFrom = fn => { const c = new Float32Array(2048); for (let i = 0; i < c.length; i++) c[i] = fn((i / (c.length - 1)) * 2 - 1); return c; };
  const driveCurve = amount => { const k = 1 + amount, t = Math.tanh(k); return curveFrom(x => Math.tanh(k * x) / t); };
  const crushCurve = levels => curveFrom(x => Math.round(x * levels) / levels);
  function makeImpulse(ctx, seconds, decay, preDelay = 0) {
    const sr = ctx.sampleRate, len = Math.floor(sr * seconds), pre = Math.floor(sr * preDelay);
    const buf = ctx.createBuffer(1, len, sr), d = buf.getChannelData(0);
    let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967295) * 2 - 1;
    for (let i = pre; i < len; i++) d[i] = rnd() * Math.pow(1 - (i - pre) / (len - pre), decay);
    return buf;
  }

  function buildChain(ctx, id, I) {
    const bq = (type, freq, gain = 0, Q = 1) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.gain.value = gain; f.Q.value = Q; return wrap(f); };
    const shaper = curve => { const s = ctx.createWaveShaper(); s.curve = curve; s.oversample = '2x'; return wrap(s); };
    const comp = (thr, ratio) => { const c = ctx.createDynamicsCompressor(); c.threshold.value = thr; c.ratio.value = ratio; c.knee.value = 10; c.attack.value = 0.003; c.release.value = 0.15; return wrap(c); };
    const gain = v => { const g = ctx.createGain(); g.gain.value = v; return wrap(g); };
    const ringMod = (freq, mix, type = 'sine') => {
      const input = ctx.createGain(), out = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain(), mod = ctx.createGain(), osc = ctx.createOscillator();
      dry.gain.value = 1 - mix; wet.gain.value = mix; mod.gain.value = 0; osc.type = type; osc.frequency.value = freq;
      osc.connect(mod.gain); osc.start();
      input.connect(dry); dry.connect(out); input.connect(mod); mod.connect(wet); wet.connect(out);
      return { input, output: out };
    };
    const vibrato = (rate, depth) => {
      const d = ctx.createDelay(0.1), lfo = ctx.createOscillator(), lg = ctx.createGain();
      d.delayTime.value = depth + 0.002; lfo.frequency.value = rate; lg.gain.value = depth;
      lfo.connect(lg); lg.connect(d.delayTime); lfo.start();
      return wrap(d);
    };
    const tremolo = (rate, depth, type = 'sine') => {
      const g = ctx.createGain(), lfo = ctx.createOscillator(), lg = ctx.createGain();
      g.gain.value = 1 - depth; lfo.type = type; lfo.frequency.value = rate; lg.gain.value = depth;
      lfo.connect(lg); lg.connect(g.gain); lfo.start();
      return wrap(g);
    };
    const comb = (ms, fb, mix) => {
      const input = ctx.createGain(), out = ctx.createGain(), d = ctx.createDelay(0.1), f = ctx.createGain(), wet = ctx.createGain(), dry = ctx.createGain();
      d.delayTime.value = ms / 1000; f.gain.value = fb; wet.gain.value = mix; dry.gain.value = 1;
      input.connect(dry); dry.connect(out); input.connect(d); d.connect(f); f.connect(d); d.connect(wet); wet.connect(out);
      return { input, output: out };
    };
    const flanger = (rate, depth, base, fb, mix) => {
      const input = ctx.createGain(), out = ctx.createGain(), d = ctx.createDelay(0.05), f = ctx.createGain(), wet = ctx.createGain(), dry = ctx.createGain(), lfo = ctx.createOscillator(), lg = ctx.createGain();
      d.delayTime.value = base; f.gain.value = fb; wet.gain.value = mix; dry.gain.value = 1; lfo.frequency.value = rate; lg.gain.value = depth;
      lfo.connect(lg); lg.connect(d.delayTime); lfo.start();
      input.connect(dry); dry.connect(out); input.connect(d); d.connect(f); f.connect(d); d.connect(wet); wet.connect(out);
      return { input, output: out };
    };
    switch (id) {
      case 'deep':
        return compose([bq('highpass', 60), bq('lowshelf', 180, 12 * I), bq('peaking', 100, 6 * I, 1), bq('highshelf', 3500, -14 * I), bq('lowpass', 7500 - 2500 * I), comp(-24, 3), gain(1.1)]);
      case 'bright':
        return compose([bq('highpass', 120), bq('lowshelf', 300, -12 * I), bq('peaking', 3000, 8 * I, 1), bq('highshelf', 5500, 10 * I), comp(-24, 3)]);
      case 'child':
        return compose([bq('highpass', 200), bq('lowshelf', 400, -14 * I), bq('peaking', 2800, 9 * I, 0.9), bq('highshelf', 5000, 8 * I)]);
      case 'robot':
        return compose([bq('highpass', 120), ringMod(48, 0.95 * I, 'sine'), comb(7, 0.55 * I, 0.7 * I), shaper(crushCurve(Math.round(64 - 48 * I))), bq('peaking', 1500, 6 * I, 2), comp(-20, 5), gain(0.9)]);
      case 'monster':
        return compose([shaper(driveCurve(10 * I)), tremolo(34, 0.35 * I, 'triangle'), bq('lowshelf', 200, 14 * I), bq('lowpass', 4600 - 2200 * I), comp(-20, 6), gain(1.1)]);
      case 'alien':
        return compose([vibrato(6.5, 0.006 * I), flanger(0.35, 0.002, 0.004, 0.55, 0.9 * I), ringMod(180, 0.45 * I, 'triangle'), bq('peaking', 2000, 8 * I, 3), bq('highshelf', 5000, 5 * I)]);
      case 'cartoon':
        return compose([bq('highpass', 220), bq('lowshelf', 300, -8 * I), bq('peaking', 1600, 11 * I, 1.5), vibrato(8, 0.0018 * I), tremolo(6, 0.12 * I), bq('highshelf', 5500, 6 * I)]);
      case 'radio':
        return compose([bq('highpass', 120 + 230 * I), bq('lowpass', 7500 - 3600 * I), bq('peaking', 3000, 7 * I, 1.2), shaper(driveCurve(3 * I)), comp(-30, 8), gain(1.5)]);
      case 'cinematic':
        return compose([bq('lowshelf', 120, 12 * I), bq('peaking', 250, 4 * I, 1), bq('highshelf', 6500, 4 * I), comp(-26, 5), gain(1.1)]);
      case 'echo':
        return compose([bq('highshelf', 7000, -4 * I)]);
      default:
        return wrap(ctx.createGain());
    }
  }

  function trimSilence(d, sr) {
    let end = d.length - 1;
    while (end > 0 && Math.abs(d[end]) < 0.003) end--;
    return d.subarray(0, Math.min(d.length, end + Math.floor(0.15 * sr)));
  }
  function encodeWav(samples, sr) {
    const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const s = clamp(samples[i], -1, 1); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    return new Blob([buf], { type: 'audio/wav' });
  }

  /* ───────────── public: process ───────────── */
  async function processPreset(audioBuffer, presetId, p, opts = {}) {
    const report = opts.onProgress || (() => {}), signal = opts.signal;
    const check = () => { if (signal && signal.aborted) throw abortError(); };
    const sr = audioBuffer.sampleRate;
    const I = clamp(p.intensity / 100, 0, 1), echo = clamp(p.echo / 100, 0, 1), reverb = clamp(p.reverb / 100, 0, 1);

    report(0.02, 'Preparing audio');
    const mono = toMono(audioBuffer);
    if (mono.length < sr * 0.1) throw new Error('The audio is too short to process (minimum 0.1 s).');

    // main pass + optional sub-octave layers
    const layers = mono.length / sr <= LAYER_MAX_SECONDS ? (LAYERS[presetId] || []) : [];
    const passes = [{ semis: 0, gain: 1 }, ...layers.map(l => ({ semis: l.semis, gain: l.gain * I }))];
    let shifted = null;
    for (let k = 0; k < passes.length; k++) {
      const ps = passes[k];
      const y = await pitchAndTempo(mono, sr, p.pitch + ps.semis, p.speed, f => report(0.05 + ((k + f) / passes.length) * 0.75, 'Shifting pitch & tempo'), signal);
      if (!shifted) shifted = y.slice();
      else { const n = Math.min(shifted.length, y.length); for (let i = 0; i < n; i++) shifted[i] += ps.gain * y[i]; }
    }
    check(); report(0.82, 'Applying voice effects');

    const isEcho = presetId === 'echo';
    const tail = Math.max(0.3, echo > 0 ? 3.6 : 0, reverb > 0 ? 3.2 : 0);
    const ctx = new OAC(1, shifted.length + Math.ceil(tail * sr), sr);
    const src = ctx.createBufferSource(), buf = ctx.createBuffer(1, shifted.length, sr);
    buf.copyToChannel(shifted, 0); src.buffer = buf;

    const chain = buildChain(ctx, presetId, I);
    const master = ctx.createGain(), limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.ratio.value = 12; limiter.knee.value = 6; limiter.attack.value = 0.002; limiter.release.value = 0.12;
    src.connect(chain.input);
    const dry = ctx.createGain(); dry.gain.value = 1 - reverb * 0.3;
    chain.output.connect(dry); dry.connect(master);
    if (echo > 0) {
      const d = ctx.createDelay(1.5), fb = ctx.createGain(), wet = ctx.createGain();
      d.delayTime.value = isEcho ? 0.4 : 0.32; fb.gain.value = 0.25 + 0.45 * echo; wet.gain.value = 0.95 * echo;
      chain.output.connect(d); d.connect(fb); fb.connect(d); d.connect(wet); wet.connect(master);
    }
    if (reverb > 0) {
      const conv = ctx.createConvolver(), wet = ctx.createGain();
      conv.buffer = makeImpulse(ctx, presetId === 'cinematic' ? 3.2 : 2.6, 2.6, presetId === 'cinematic' ? 0.04 : 0.015);
      wet.gain.value = 1.3 * reverb;
      chain.output.connect(conv); conv.connect(wet); wet.connect(master);
    }
    if (presetId === 'radio') { // faint broadcast hiss
      const nb = ctx.createBuffer(1, ctx.length, sr), nd = nb.getChannelData(0); let seed = 99;
      for (let i = 0; i < nd.length; i++) nd[i] = (((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967295) * 2 - 1);
      const ns = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), ng = ctx.createGain();
      ns.buffer = nb; bp.type = 'bandpass'; bp.frequency.value = 3200; bp.Q.value = 0.7; ng.gain.value = 0.02 * I;
      ns.connect(bp); bp.connect(ng); ng.connect(master); ns.start();
    }
    master.connect(limiter); limiter.connect(ctx.destination);
    src.start();

    const rendered = await ctx.startRendering();
    check(); report(0.95, 'Finalising audio');

    const data = trimSilence(rendered.getChannelData(0), sr).slice();
    let peak = 0; for (let i = 0; i < data.length; i++) { const a = Math.abs(data[i]); if (a > peak) peak = a; }
    if (peak < 1e-5) throw new Error('The processed audio is silent. Try different settings.');
    const g = 0.89 / peak; for (let i = 0; i < data.length; i++) data[i] *= g;

    const blob = encodeWav(data, sr);
    report(1, 'Done');
    return { blob, duration: data.length / sr, sampleRate: sr, peaks: peaks(data, 240), samples: data };
  }

  /* ───────────── built-in demo voice (formant synthesizer) ───────────── */
  let demoPromise = null;
  function demoVoice() {
    return demoPromise || (demoPromise = (async () => {
      const sr = 44100, ctx = new OAC(1, Math.floor(sr * 3.7), sr);
      const V = { e: [530, 1840, 2480], o: [500, 900, 2500], i: [300, 2300, 3000], a: [780, 1200, 2500] };
      // [start, length, vowel, pitch Hz] — roughly "hel-lo, this is voice-morph"
      const S = [[0.05, 0.34, 'e', 128], [0.45, 0.4, 'o', 116], [1.0, 0.22, 'i', 120], [1.3, 0.2, 'i', 112], [1.7, 0.18, 'o', 126], [1.9, 0.26, 'i', 132], [2.3, 0.3, 'e', 122], [2.7, 0.28, 'o', 118], [3.05, 0.5, 'a', 104]];
      const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 120;
      const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = 5; lg.gain.value = 2.2; lfo.connect(lg); lg.connect(osc.frequency); lfo.start();
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5500;
      const env = ctx.createGain(); env.gain.value = 0;
      osc.connect(lp); lp.connect(env);
      const mix = ctx.createGain(); mix.gain.value = 1;
      const bands = [[7, 1], [9, 0.7], [10, 0.4]].map(([Q, g], i) => {
        const b = ctx.createBiquadFilter(), gn = ctx.createGain(); b.type = 'bandpass'; b.Q.value = Q; b.frequency.value = V.e[i]; gn.gain.value = g * 3;
        env.connect(b); b.connect(gn); gn.connect(mix); return b;
      });
      S.forEach(([t, d, v, f]) => {
        osc.frequency.setTargetAtTime(f, t, 0.04); osc.frequency.setTargetAtTime(f * 0.93, t + d * 0.6, 0.08);
        bands.forEach((b, i) => b.frequency.setTargetAtTime(V[v][i], t, 0.03));
        env.gain.setTargetAtTime(1, t, 0.015); env.gain.setTargetAtTime(0, t + d, 0.03);
      });
      mix.connect(ctx.destination); osc.start();
      const buf = await ctx.startRendering(), d = buf.getChannelData(0);
      let peak = 0; for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
      for (let i = 0; i < d.length; i++) d[i] *= 0.8 / (peak || 1);
      return buf;
    })());
  }

  global.VoiceEngine = { supported, PRESETS, NEUTRAL, decode, clip, demoVoice, peaks, toMono, processPreset, encodeWav };
})(window);

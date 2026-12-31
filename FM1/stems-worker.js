// SPDX-License-Identifier: GPL-3.0-only
// AUXO.: renders one stem of an FM-1 song with the firmware's own engine (stems.wasm, firmware/host/stems.c).
// job: { id, song, data: { samples: [4 x bytes|null], bank, kits }, units, lanes, tex, gain }  ->  { info, wav, crc, peak, events }
let module = null;
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
export function crc32(b, c = 0) { c = ~c >>> 0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }

export async function setup(bytes) { module = await WebAssembly.compile(bytes); }

async function engine(song, data) {
  const { exports: x } = await WebAssembly.instantiate(module, {});
  const put = (p, b) => new Uint8Array(x.memory.buffer, p, b.length).set(b);
  x.stems_init();
  if (data.bank && data.bank.length === 3472) put(x.stems_bank(), data.bank);
  const buf = x.preview_buffer();
  if (data.kits) { put(buf, data.kits); x.stems_kits(data.kits.length); }
  (data.samples || []).forEach((s, k) => {
    if (!s || s.length > 0x14000) return;
    new Uint8Array(x.memory.buffer, buf, 0x14000).fill(255);
    put(buf, s); x.preview_sample(k);
  });
  put(buf, song);
  if (!x.stems_load(song.length)) return null;
  return x;
}
function cstr(x, p) { const m = new Uint8Array(x.memory.buffer); let s = ''; while (m[p]) s += String.fromCharCode(m[p++]); return s; }

function wavHeader(frames) {
  const b = new DataView(new ArrayBuffer(44)), n = frames * 6, w = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); b.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 2, true);
  b.setUint32(24, 44100, true); b.setUint32(28, 44100 * 6, true); b.setUint16(32, 6, true); b.setUint16(34, 24, true); w(36, 'data'); b.setUint32(40, n, true);
  return new Uint8Array(b.buffer);
}

export async function info(song, data) {
  const x = await engine(song, data);
  if (!x) return null;
  const i = n => x.stems_info(n);
  return { bpm: i(0), sixteenths: i(1), texture: i(2) !== 0, lanes: i(3), steps: [4, 5, 6, 7].map(i), muted: [8, 9, 10, 11].map(i),
           names: [0, 1, 2, 3].map(k => cstr(x, x.stems_name(k))) };
}

// The loop is played twice and the second time is kept: echoes and reverb of the end are already there at the start.
export async function render(job) {
  const x = await engine(job.song, job.data);
  if (!x) throw new Error('not a song');
  const bpm = x.stems_info(0), frames = Math.round(x.stems_info(1) * 15 * 44100 / bpm);
  x.stems_start(job.units, job.lanes, job.tex ? 1 : 0);
  const out = new Float32Array(frames * 2), N = 4096;
  for (let pos = 0; pos < 2 * frames; pos += N) {
    const p = x.stems_run(N);
    if (pos + N <= frames) continue;
    const f = new Float32Array(x.memory.buffer, p, N * 2), a = Math.max(0, frames - pos), z = Math.min(N, 2 * frames - pos);
    out.set(f.subarray(a * 2, z * 2), (pos + a - frames) * 2);
  }
  let peak = 0;
  for (let i = 0; i < out.length; i++) { const v = Math.abs(out[i]); if (v > peak) peak = v; }
  const n = x.stems_events(), ev = new Uint32Array(x.memory.buffer, x.stems_event_buf(), n * 2).slice();
  if (peak < 1e-4) return { peak: 0, frames, events: ev };
  const gain = job.gain || 0.5 / peak, wav = new Uint8Array(44 + frames * 6);   // the mix peaks at -6 dB, the stems keep their level in it
  wav.set(wavHeader(frames));
  for (let i = 0, o = 44; i < out.length; i++) {
    const v = Math.max(-8388608, Math.min(8388607, Math.round(out[i] * gain * 8388607)));
    wav[o++] = v & 255; wav[o++] = (v >> 8) & 255; wav[o++] = (v >> 16) & 255;
  }
  return { peak, gain, frames, wav, crc: crc32(wav), events: ev };
}

if (typeof WorkerGlobalScope !== 'undefined') onmessage = async ({ data: m }) => {
  try {
    if (m.wasm) { await setup(m.wasm); postMessage({ id: m.id, result: true }); return; }
    const r = m.info ? await info(m.song, m.data) : await render(m);
    postMessage({ id: m.id, result: r }, r && r.wav ? [r.wav.buffer] : []);
  } catch (e) { postMessage({ id: m.id, error: String(e && e.message || e) }); }
};

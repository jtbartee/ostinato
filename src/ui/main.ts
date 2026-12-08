/**
 * OSTINATO user interface. All audio work happens in the render worker; this
 * module manages settings, progress, playback of the exact exported master,
 * downloads and the information panels (real measurements only).
 */
import './styles.css';
import { ROOT_LABELS } from '../engine/theory/pitch.ts';
import { SCALES, SCALE_IDS } from '../engine/theory/scales.ts';
import { ECOSYSTEMS, ECOSYSTEM_IDS } from '../engine/ecosystems.ts';
import { freshSeed, normalizeSeed } from '../engine/rng.ts';
import { ENGINE_VERSION, MIN_DURATION_SEC, MAX_DURATION_SEC } from '../engine/version.ts';
import type { Character, Settings } from '../engine/types.ts';
import { STAGES, fmtTime } from '../pipeline/pipeline.ts';
import type { FromWorker, ToWorker } from '../worker/protocol.ts';
import { Viz, type VizData } from './viz.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// ── Settings state ─────────────────────────────────────────────────────────
interface UiState { root: number; scale: Settings['scale']; durationSec: number; character: Character; seed: string }
const DURATIONS = [60, 180, 300, 600, 1200, 1800];
const stored = (() => { try { return JSON.parse(localStorage.getItem('ostinato.settings') ?? 'null') as Partial<UiState> | null; } catch { return null; } })();
const state: UiState = {
  root: typeof stored?.root === 'number' ? stored.root : 2,
  scale: stored?.scale ?? 'auto',
  durationSec: typeof stored?.durationSec === 'number' ? stored.durationSec : 300,
  character: stored?.character ?? 'unrestricted',
  seed: freshSeed(),
};
let lastRenderedSeed: string | null = null;
const save = () => { try { localStorage.setItem('ostinato.settings', JSON.stringify({ ...state, seed: undefined })); } catch { /* private mode */ } };

function radioGroup(container: HTMLElement, items: { value: string; html: string; label: string }[], current: string, onPick: (v: string) => void) {
  container.innerHTML = '';
  const buttons = items.map((it) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(it.value === current));
    b.setAttribute('aria-label', it.label);
    b.tabIndex = it.value === current ? 0 : -1;
    b.innerHTML = it.html;
    b.dataset.value = it.value;
    b.addEventListener('click', () => select(it.value, true));
    container.appendChild(b);
    return b;
  });
  const select = (v: string, fire: boolean) => {
    for (const b of buttons) { const on = b.dataset.value === v; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
    if (fire) onPick(v);
  };
  container.addEventListener('keydown', (e) => {
    const i = buttons.findIndex((b) => b === document.activeElement);
    if (i < 0) return;
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const nb = buttons[(i + step + buttons.length) % buttons.length];
    nb.focus(); nb.click();
  });
  return { select: (v: string) => select(v, false) };
}

radioGroup($('roots'), ROOT_LABELS.map((l, i) => ({ value: String(i), html: esc(l.split(' / ')[0]), label: l })), String(state.root), (v) => { state.root = Number(v); save(); });

const scaleSel = $<HTMLSelectElement>('scale');
scaleSel.innerHTML = `<option value="auto">Automatic</option>` + SCALE_IDS.map((id) => `<option value="${id}">${esc(SCALES[id].name)}</option>`).join('');
scaleSel.value = state.scale;
scaleSel.addEventListener('change', () => { state.scale = scaleSel.value as Settings['scale']; save(); });

const durCustom = $<HTMLInputElement>('dur-custom');
const durGroup = radioGroup($('durations'), DURATIONS.map((s) => ({ value: String(s), html: `${s / 60} min`, label: `${s / 60} minutes` })), String(state.durationSec), (v) => {
  state.durationSec = Number(v); durCustom.value = ''; durCustom.classList.remove('invalid'); save();
});
if (!DURATIONS.includes(state.durationSec)) durCustom.value = fmtTime(state.durationSec);
function parseDuration(s: string): number | null {
  const m = s.trim().match(/^(\d{1,2})(?::(\d{1,2}))?$/);
  if (!m) return null;
  const sec = Number(m[1]) * 60 + (m[2] ? Number(m[2]) : 0);
  if (m[2] && Number(m[2]) > 59) return null;
  return sec >= MIN_DURATION_SEC && sec <= MAX_DURATION_SEC ? sec : null;
}
durCustom.addEventListener('input', () => {
  if (!durCustom.value.trim()) { durCustom.classList.remove('invalid'); return; }
  const v = parseDuration(durCustom.value);
  durCustom.classList.toggle('invalid', v === null);
  durCustom.setAttribute('aria-invalid', String(v === null));
  if (v !== null) { state.durationSec = v; durGroup.select(DURATIONS.includes(v) ? String(v) : ''); save(); }
});

radioGroup($('characters'), [
  { value: 'unrestricted', html: `<strong>Unrestricted</strong><span>Blends any compatible ecosystems.</span>`, label: 'Unrestricted' },
  ...ECOSYSTEM_IDS.map((id) => ({ value: id, html: `<strong>${esc(ECOSYSTEMS[id].name)}</strong><span>${esc(ECOSYSTEMS[id].blurb)}</span>`, label: ECOSYSTEMS[id].name })),
], state.character, (v) => { state.character = v as Character; save(); });

const seedIn = $<HTMLInputElement>('seed');
seedIn.value = state.seed;
seedIn.addEventListener('input', () => { state.seed = seedIn.value; });
seedIn.addEventListener('blur', () => { seedIn.value = state.seed = normalizeSeed(seedIn.value); });
$('seed-new').addEventListener('click', () => { seedIn.value = state.seed = freshSeed(); });
$('seed-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(normalizeSeed(seedIn.value)); flash($('seed-copy'), 'Copied'); } catch { seedIn.select(); }
});
$('seed-last').addEventListener('click', () => { if (lastRenderedSeed) seedIn.value = state.seed = lastRenderedSeed; });
function flash(el: HTMLElement, text: string) { const t = el.textContent; el.textContent = text; setTimeout(() => { el.textContent = t; }, 1200); }
$('engine-version').textContent = `engine ${ENGINE_VERSION}`;

// ── Worker & generation ───────────────────────────────────────────────────
const worker = new Worker(new URL('../worker/render.worker.ts', import.meta.url), { type: 'module' });
let jobId = 0;
let busy = false;
const urls: string[] = [];
const viz = new Viz($<HTMLCanvasElement>('viz'));
let lastResult: { json: Record<string, any>; wav: Blob } | null = null;

function setBusy(b: boolean) {
  busy = b;
  for (const id of ['btn-new', 'btn-render', 'btn-stems']) ($(id) as HTMLButtonElement).disabled = b;
}

function stageList(kind: 'generate' | 'stems') {
  const ol = $('stages');
  ol.innerHTML = '';
  const list = kind === 'stems' ? [{ id: 'stems', label: 'Rendering stems' }] : STAGES;
  for (const s of list) {
    const li = document.createElement('li');
    li.dataset.stage = s.id;
    li.innerHTML = `<span>${esc(s.label)}</span><div class="mini"><div></div></div><span class="det"></span>`;
    ol.appendChild(li);
  }
}

function start(newSeed: boolean) {
  if (busy) return;
  if (newSeed) seedIn.value = state.seed = freshSeed();
  state.seed = normalizeSeed(seedIn.value || freshSeed());
  seedIn.value = state.seed;
  const custom = durCustom.value.trim() ? parseDuration(durCustom.value) : null;
  if (durCustom.value.trim() && custom === null) { showError('Custom duration must be between 1:00 and 30:00 (m:ss).'); return; }
  const settings: Settings = { root: state.root, scale: state.scale, durationSec: custom ?? state.durationSec, character: state.character, seed: state.seed };
  const id = ++jobId;
  hideError();
  stageList('generate');
  $('progress').hidden = false;
  $('empty').hidden = true;
  setBusy(true);
  const audio = $<HTMLAudioElement>('audio');
  audio.pause();
  viz.set({ duration: settings.durationSec, barSec: 1, sections: [], instruments: [], shortTerm: [], peaks: [] });
  post({ type: 'generate', id, settings });
}
const post = (m: ToWorker) => worker.postMessage(m);
$('btn-new').addEventListener('click', () => start(true));
$('btn-render').addEventListener('click', () => start(false));
$('btn-cancel').addEventListener('click', () => { post({ type: 'cancel', id: jobId }); $('progress-label').textContent = 'Cancelling…'; });

function showError(msg: string) { const e = $('error'); e.textContent = msg; e.hidden = false; }
function hideError() { $('error').hidden = true; }

worker.onmessage = (e: MessageEvent<FromWorker>) => {
  const m = e.data;
  if (m.id !== jobId) return;
  switch (m.type) {
    case 'progress': {
      const pct = Math.round(m.overall * 100);
      $('progress-fill').style.width = `${(m.overall * 100).toFixed(1)}%`;
      $('progress-bar').setAttribute('aria-valuenow', String(pct));
      $('progress-pct').textContent = `${pct}%`;
      const label = m.stage === 'stems' ? 'Rendering stems' : STAGES.find((s) => s.id === m.stage)?.label ?? m.stage;
      $('progress-label').textContent = `${label}${m.detail ? ` — ${m.detail}` : ''}`;
      let seen = false;
      for (const li of Array.from($('stages').children) as HTMLElement[]) {
        const isCur = li.dataset.stage === m.stage;
        if (isCur) seen = true;
        li.classList.toggle('active', isCur);
        li.classList.toggle('done', !seen);
        const bar = li.querySelector('.mini > div') as HTMLElement;
        if (isCur) { bar.style.width = `${(m.fraction * 100).toFixed(1)}%`; (li.querySelector('.det') as HTMLElement).textContent = `${Math.round(m.fraction * 100)}%`; }
        else if (!seen) { bar.style.width = '100%'; (li.querySelector('.det') as HTMLElement).textContent = 'done'; }
      }
      break;
    }
    case 'peaks': viz.addPeaks(m.peaks, m.fromSec); break;
    case 'done': onDone(m); break;
    case 'stemsDone': onStems(m); break;
    case 'cancelled': $('progress').hidden = true; setBusy(false); if (!lastResult) $('empty').hidden = false; else { $('piece').hidden = false; restoreViz(); } break;
    case 'error': $('progress').hidden = true; setBusy(false); showError(`Something went wrong: ${m.message}`); if (!lastResult) $('empty').hidden = false; break;
  }
};

function objectUrl(b: Blob) { const u = URL.createObjectURL(b); urls.push(u); return u; }
function vizFromJson(json: Record<string, any>, peaks: number[]): VizData {
  return {
    duration: json.timing.durationSec, barSec: json.barSec, sections: json.arrangement,
    instruments: json.instruments.map((x: any) => ({ label: x.label, role: x.role })),
    shortTerm: json.measurements.master.shortTermLufsPerSecond, peaks,
  };
}
let lastPeaks: number[] = [];
function restoreViz() { if (lastResult) viz.set(vizFromJson(lastResult.json, lastPeaks.slice())); }

function onDone(m: Extract<FromWorker, { type: 'done' }>) {
  setBusy(false);
  $('progress').hidden = true;
  for (const u of urls.splice(0)) URL.revokeObjectURL(u);
  const json = m.summary.json as Record<string, any>;
  lastResult = { json, wav: m.wav };
  lastRenderedSeed = json.seed;
  ($('seed-last') as HTMLButtonElement).disabled = false;
  const audio = $<HTMLAudioElement>('audio');
  audio.src = objectUrl(m.wav);
  audio.load();
  const name = m.summary.filename;
  const wavA = $<HTMLAnchorElement>('dl-wav'); wavA.href = audio.src; wavA.download = name;
  wavA.textContent = `Download master WAV (${(m.wav.size / 1048576).toFixed(1)} MB)`;
  const jsonA = $<HTMLAnchorElement>('dl-json'); jsonA.href = objectUrl(new Blob([m.jsonText], { type: 'application/json' })); jsonA.download = name.replace(/\.wav$/, '.json');
  const midiA = $<HTMLAnchorElement>('dl-midi'); midiA.href = objectUrl(m.midi); midiA.download = name.replace(/\.wav$/, '.mid');
  $('stems').hidden = true; $('stems').innerHTML = '';
  // peaks were streamed into the provisional viz; keep them
  const cur = (viz as unknown as { data: VizData | null }).data;
  lastPeaks = cur?.peaks ?? [];
  viz.set(vizFromJson(json, lastPeaks));
  fillInfo(json, m.spool);
  $('piece').hidden = false;
  updateTime();
}

// ── Info panels ───────────────────────────────────────────────────────────
const f1 = (x: number | null | undefined, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toFixed(d));
function dl(el: HTMLElement, rows: [string, string][]) { el.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join(''); }

function fillInfo(j: Record<string, any>, spool: string) {
  const dna = j.dna;
  const eco = Object.entries(dna.ecosystems as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([k, w]) => `${ECOSYSTEMS[k as keyof typeof ECOSYSTEMS]?.name ?? k} ${Math.round(w * 100)}%`).join(' · ');
  $('title').textContent = j.title;
  $('subtitle').textContent = `${j.key.rootName} ${j.key.scaleName} · ${j.tempo} BPM · ${j.meter.label} · ${fmtTime(j.timing.durationSec)} · seed ${j.seed}`;
  const harm = j.harmony[0];
  const meas = j.measurements.master;
  const prim = j.motifs.find((x: any) => x.id === j.primaryMotifId);
  dl($('info-music'), [
    ['Key', `${esc(j.key.rootName)} ${esc(j.key.scaleName)}${j.key.harmonicScale !== j.key.scale ? ` <span class="tag">harmony: ${esc(SCALES[j.key.harmonicScale as keyof typeof SCALES].name)}</span>` : ''}${dna.scaleAuto ? ' <span class="tag">chosen automatically</span>' : ''}`],
    ['Tempo / meter', `${j.tempo} BPM · ${esc(j.meter.label)}${dna.swing > 0.02 ? ` · swing ${Math.round(dna.swing * 100)}%` : ''}`],
    ['Groove', esc(dna.grooveFamily)],
    ['Character', esc(eco)],
    ['Mood', esc(dna.emotionalCharacter)],
    ['Harmony', `${esc(harm.strategy)}: ${harm.chords.map((c: any) => esc(c.symbol)).join(' – ')}`],
    ['Primary motif', `${esc(prim?.kind ?? '')}, ${prim?.notes.length ?? 0} notes over ${(prim?.cycleSteps ?? 0) / 4} beats · repetition ${esc(dna.repetition.strategy)}`],
    ['Form', `${j.arrangement.length} sections · ${esc(dna.journey.join(' + '))} · opening ${esc(dna.opening)} · ending ${esc(dna.ending)}`],
    ['Instruments', String(j.instruments.length)],
  ]);
  dl($('info-measured'), [
    ['Integrated', `${f1(meas.integratedLufs, 1)} LUFS <span class="tag">target ${f1(j.mastering.decision.targetLufs, 1)}</span>`],
    ['True peak', `${f1(meas.truePeakDbtp, 2)} dBTP <span class="tag">ceiling −1.0</span>`],
    ['Loudness range', `${f1(meas.loudnessRangeLu, 1)} LU`],
    ['Max short-term', `${f1(meas.maxShortTermLufs, 1)} LUFS`],
    ['Peak-to-loudness', `${f1(meas.truePeakDbtp - meas.integratedLufs, 1)} dB`],
    ['Stereo correlation', f1(meas.correlation, 2)],
    ['Duration', `${fmtTime(meas.durationSec)} · ${meas.samples.toLocaleString()} samples`],
    ['Format', '48 kHz · 24-bit PCM · stereo · TPDF dither'],
    ['Checks', [j.mastering.applied.targetMet.loudness ? 'loudness ✓' : 'loudness ✗', j.mastering.applied.targetMet.truePeak ? 'true peak ✓' : 'true peak ✗', j.mastering.applied.targetMet.duration ? 'exact length ✓' : 'length ✗', meas.clippedSamples === 0 ? 'no clipping ✓' : `${meas.clippedSamples} clipped`, meas.invalidSamples === 0 ? 'no invalid samples ✓' : `${meas.invalidSamples} invalid`].map((t) => `<span class="tag">${esc(t)}</span>`).join('')],
  ]);
  const barSec = j.barSec;
  const lead = 0.05;
  $('info-form').innerHTML = `<table><thead><tr><th>Section</th><th>Kind</th><th>Start</th><th>Bars</th><th>Harmony</th><th>Entering via</th><th>Active</th></tr></thead><tbody>${
    j.arrangement.map((s: any) => `<tr><td>${esc(s.label)}</td><td>${esc(s.kind)}</td><td class="mono">${fmtTime(lead + s.startBar * barSec)}</td><td class="mono">${s.bars}</td><td>${esc(s.progressionId)}</td><td>${esc(s.transitionIn)}</td><td>${s.instruments.map((x: any) => esc(j.instruments[x.inst].label)).join(', ')}</td></tr>`).join('')
  }</tbody></table>
  <table><thead><tr><th>Instrument</th><th>Role</th><th>Synthesis</th><th>Register</th><th>Stem</th></tr></thead><tbody>${
    j.instruments.map((x: any) => `<tr><td>${esc(x.label)}</td><td>${esc(x.role)}</td><td>${esc(x.algo)}</td><td class="mono">${x.algo === 'drum' ? '—' : `${x.register[0]}–${x.register[1]}`}</td><td>${esc(x.group)}</td></tr>`).join('')
  }</tbody></table>`;
  const d = j.mastering.decision, a = j.mastering.applied, pre = j.measurements.premaster;
  $('info-master').innerHTML = `
    <p>Premaster: ${f1(pre.integratedLufs)} LUFS, ${f1(pre.truePeakDbtp, 2)} dBTP, LRA ${f1(pre.loudnessRangeLu)} LU, crest ${f1(pre.crestDb)} dB. Mix-bus trim ${f1(j.mix.mixTrimDb, 2)} dB.</p>
    <table><tbody>
      <tr><th>Loudness target</th><td>${f1(d.targetLufs)} LUFS — ${esc(d.targetReason)}</td></tr>
      <tr><th>Gain</th><td>${f1(a.appliedGainDb, 2)} dB${a.corrections.length ? ` (after ${a.corrections.length} verification correction${a.corrections.length > 1 ? 's' : ''})` : ''}</td></tr>
      <tr><th>DC removal</th><td>${d.dcBlock ? 'applied' : 'not needed'}</td></tr>
      <tr><th>EQ</th><td>${d.eq.length ? d.eq.map((e: any) => `${esc(e.type)} ${e.freq} Hz ${e.type === 'highpass' ? '' : `${e.gainDb > 0 ? '+' : ''}${f1(e.gainDb)} dB`} — ${esc(e.reason)}`).join('<br>') : 'none needed'}</td></tr>
      <tr><th>Compression</th><td>${d.compressor ? `${d.compressor.ratio}:1 at ${f1(d.compressor.thresholdDb)} dB — ${esc(d.compressor.reason)}; max ${f1(a.compressorMaxGrDb)} dB` : 'none needed'}</td></tr>
      <tr><th>Limiter</th><td>true-peak, ceiling ${f1(a.limiterCeilingDb, 2)} dB; max reduction ${f1(a.limiterMaxGrDb, 2)} dB; ${(a.limiterSamplesOver1dB / 48000).toFixed(2)} s above 1 dB reduction</td></tr>
      ${a.corrections.map((c: any) => `<tr><th>Correction</th><td>${esc(c.reason)} → gain ${f1(c.gainDb, 2)} dB, ceiling ${f1(c.ceilingDb, 2)} dB</td></tr>`).join('')}
    </tbody></table>
    <table><thead><tr><th>Instrument calibration</th><th>Isolated loudness</th><th>Peak</th><th>Gain</th></tr></thead><tbody>${
      j.mix.calibration.map((c: any) => `<tr><td>${esc(j.instruments[c.inst].label)}</td><td class="mono">${f1(c.measuredLufs)} LUFS</td><td class="mono">${f1(c.peakDbfs)} dBFS</td><td class="mono">${f1(c.gainDb)} dB${c.peakCapped ? ' (peak-capped)' : ''}</td></tr>`).join('')
    }</tbody></table>`;
  const evCount = j.events.length;
  $('info-diag').innerHTML = `<table><tbody>
    <tr><th>Engine</th><td>${esc(j.engineVersion)}</td></tr>
    <tr><th>Note events</th><td class="mono">${evCount.toLocaleString()}</td></tr>
    <tr><th>Premaster storage</th><td>${esc(spool === 'opfs' ? 'Origin Private File System (disk)' : spool === 'memory' ? 'memory' : 're-rendered for the mastering pass (no storage)')}</td></tr>
    <tr><th>DC offset</th><td class="mono">${meas.dcOffset.map((x: number) => x.toExponential(1)).join(' / ')}</td></tr>
    <tr><th>Leading / trailing silence</th><td class="mono">${f1(meas.leadingSilenceSec, 3)} s / ${f1(meas.trailingSilenceSec, 3)} s</td></tr>
    <tr><th>Octave bands (dB re max)</th><td class="mono">${meas.octaveBandsDb.map((x: number) => f1(x, 0)).join(' ')}</td></tr>
    <tr><th>Notes</th><td>${(j.notes as string[]).map(esc).join('<br>') || '—'}</td></tr>
  </tbody></table>`;
}

// ── Transport (plays the exact downloaded master) ─────────────────────────
const audio = $<HTMLAudioElement>('audio');
const seek = $<HTMLInputElement>('t-seek');
const vol = $<HTMLInputElement>('t-vol');
const playBtn = $('t-play');
audio.volume = 0.8;
vol.addEventListener('input', () => { audio.volume = Number(vol.value) / 100; });
playBtn.addEventListener('click', () => { if (audio.paused) void audio.play(); else audio.pause(); });
$('t-stop').addEventListener('click', () => { audio.pause(); audio.currentTime = 0; updateTime(); });
$('t-restart').addEventListener('click', () => { audio.currentTime = 0; void audio.play(); });
let seeking = false;
seek.addEventListener('input', () => { seeking = true; const d = audio.duration || 0; $('t-elapsed').textContent = fmtTime((Number(seek.value) / 1000) * d); });
seek.addEventListener('change', () => { const d = audio.duration || 0; audio.currentTime = (Number(seek.value) / 1000) * d; seeking = false; updateTime(); });
$('viz').addEventListener('click', (e) => { if (!lastResult || !audio.src) return; audio.currentTime = viz.timeAt((e as MouseEvent).clientX); updateTime(); });
audio.addEventListener('play', () => { playBtn.textContent = '❚❚'; playBtn.setAttribute('aria-label', 'Pause'); tick(); });
audio.addEventListener('pause', () => { playBtn.textContent = '▶'; playBtn.setAttribute('aria-label', 'Play'); });
audio.addEventListener('ended', () => { playBtn.textContent = '▶'; updateTime(); });
audio.addEventListener('timeupdate', () => { if (reducedMotion.matches) updateTime(); });
audio.addEventListener('loadedmetadata', updateTime);
function updateTime() {
  const d = Number.isFinite(audio.duration) ? audio.duration : 0, t = audio.currentTime || 0;
  if (!seeking) { seek.value = String(d ? Math.round((t / d) * 1000) : 0); $('t-elapsed').textContent = fmtTime(t); }
  $('t-remaining').textContent = `-${fmtTime(Math.max(0, d - t))}`;
  viz.setPlayhead(d ? t : -1);
}
function tick() {
  if (audio.paused) return;
  updateTime();
  if (!reducedMotion.matches) requestAnimationFrame(tick);
}
document.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement).tagName;
  if (e.code === 'Space' && !['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A'].includes(tag) && lastResult) { e.preventDefault(); playBtn.click(); }
});

// ── Stems ─────────────────────────────────────────────────────────────────
$('btn-stems').addEventListener('click', () => {
  if (!lastResult || busy) return;
  const j = lastResult.json;
  const groups = new Set<string>(j.instruments.map((x: any) => x.group)); groups.add('effects');
  const mb = (groups.size * (58 + j.timing.totalSamples * 8)) / 1048576;
  if (mb > 600 && !confirm(`Stems for this piece are ${groups.size} × 32-bit float WAV, about ${Math.round(mb)} MB in total. Your browser must hold or store them until downloaded. Continue?`)) return;
  const id = ++jobId;
  stageList('stems');
  $('progress').hidden = false;
  setBusy(true);
  post({ type: 'stems', id });
});
function onStems(m: Extract<FromWorker, { type: 'stemsDone' }>) {
  setBusy(false);
  $('progress').hidden = true;
  const base = $<HTMLAnchorElement>('dl-wav').download.replace(/\.wav$/, '');
  const box = $('stems');
  box.innerHTML = `<strong>Stems</strong> — 48 kHz 32-bit float, sample-aligned, each exactly the master's length.
    They are pre-mastering: together they sum to the premaster; the master adds EQ/compression/limiting/dither to the sum.
    Shared delay and reverb returns are a separate stem. Stored in ${m.storage === 'opfs' ? 'browser file storage' : 'memory'}.
    <ul>${m.stems.map((s) => `<li><a href="${objectUrl(s.file)}" download="${esc(base)}_stem-${esc(s.name)}.wav">${esc(s.label)}</a> <span class="hint">${(s.bytes / 1048576).toFixed(0)} MB</span></li>`).join('')}</ul>`;
  box.hidden = false;
}

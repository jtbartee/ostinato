# OSTINATO

**Jellyfish Lake Instruments — Studies in Repetition and Variation**

OSTINATO is a procedural instrument for psychedelic electronic composition. You choose a key, a
length (1–30 minutes), optionally a scale/mode and a musical character; OSTINATO composes an original
piece from a seed, synthesises every sound, mixes it, masters it adaptively, verifies the result, and
hands you a 48 kHz / 24-bit stereo WAV, together with the full composition data (JSON), a MIDI file and,
on request, stems.

Everything runs locally in the browser (or in Node for the command-line tools). There is no backend,
no sample library, no network access during generation, and no machine-learning model.

---

## Quick start

```bash
npm install
npm run dev          # development server
npm run build        # type-check + production build into dist/
npm run preview      # serve dist/ on http://localhost:8671
npm test             # full test suite (≈1 minute)
```

`dist/` is a static site: deploy it to any static host. It uses a module Web Worker, so serve it over
HTTP(S) (opening `index.html` from the filesystem will not work).

Command-line tools (Node ≥ 22.6, which runs TypeScript directly):

```bash
node tools/render.ts --seed K7QM-2XRA --root D --scale auto --minutes 5 --character dub --out out
node tools/diversity.ts 100          # compose 100 plans and report how varied they are
node tools/evaluate.ts --minutes 3   # render the listening-evaluation seed set + EVALUATION.md
```

## Using the instrument

| Control | Meaning |
|---|---|
| **Root** | Tonic pitch class (12 keys). |
| **Scale / mode** | *Automatic* (chosen from the piece's mood), Major, Natural Minor, Dorian, Mixolydian, Lydian, Major Pentatonic, Minor Pentatonic. With a pentatonic scale, melodies stay pentatonic while harmony draws on a heptatonic parent mode. |
| **Duration** | Presets (1, 3, 5, 10, 20, 30 min) or custom `m:ss` from 1:00 to 30:00. The export is exactly this long, to the sample. |
| **Musical character** | *Unrestricted* blends compatible ecosystems; or pick one of Pastoral Psychedelia, Submerged Dub, Cosmic Motorik, Weightless Ambient, Liquid Electronics, Organic Microsound (which may still borrow lightly from compatible neighbours). |
| **Seed** | Identifies the piece. **Compose new piece** draws a fresh seed and renders it. **Render this seed** renders exactly the seed shown (type one in, paste one, or press *Last* to restore the previous piece's seed). *New* only proposes a seed; it does not render. |

During generation each stage reports its own real progress (composition, calibration, premaster
render, analysis, mastering/encoding, verification, packaging), and *Cancel* stops the job between
chunks. When it finishes:

* the transport plays **the exact file you download** (the WAV Blob itself); volume affects playback only;
* the display shows the arrangement (sections and when each instrument plays), the mastered waveform
  envelope and the measured short-term loudness — all real data; click it to seek;
* the panels show the musical decisions and the **measured** loudness, true peak, loudness range,
  correlation, duration and checks, plus every mixing and mastering decision with its reason.

---

## Architecture

```
src/
  engine/            composition (pure, deterministic, no audio)
    rng.ts             seeded PRNG (cyrb128 → sfc32), named independent streams, fresh seeds
    version.ts         ENGINE_VERSION, sample rate, PPQ, limits
    theory/            pitch, scales, chords (avoid-note rules), voicing & voice leading
    ecosystems.ts      the six sonic ecosystems as weighted tendencies, and blending
    dna.ts             "musical DNA": mood, tempo, meter, groove, scale, harmony, motif, form, ending
    harmony.ts         progression strategies (stasis, oscillation, cycle, descent, drift, pedal)
    rhythm.ts          groove families, metric weights, euclidean patterns, correlated humanisation
    motif.ts           motif generation, 15 transformations, similarity, motif memory (library)
    counterpoint.ts    counter-motif against the primary motif and harmony
    families.ts        instrument families (curated patch spaces) and percussion kits
    orchestration.ts   choosing instruments, roles, spectral occupancy, pans/sends/EQ
    arrangement.ts     sections, independent trajectories, material grammar, activity, transitions
    realize.ts         turning the plan into note events and automation
    compose.ts         the pipeline settings+seed → Composition
  dsp/               primitives: band-limited oscillators, TPT SVF, biquads, ADAA saturation,
                     delay lines, envelopes, chorus/phaser/tape/autopan/widener, FDN reverb, tempo delay
  synth/             voices (subtractive, FM, additive, modal, Karplus–Strong, breath, formant,
                     grain, noise bed, drums) and the voice pool
  render/            channel strips, block renderer (stems + effect returns), calibration
  master/            BS.1770 loudness, LRA, true peak, analysis, decisions, limiter, dither
  export/            WAV (24-bit PCM, 32-bit float), MIDI, composition JSON
  pipeline/          the end-to-end pipeline, premaster spools, stems
  worker/            render worker and message protocol
  ui/                interface, visualisation, styles
tools/               render / diversity / evaluate CLIs
tests/               unit and integration tests
```

The composition is a plain JSON object (`Composition`, `src/engine/types.ts`) expressed in musical
time (ticks, PPQ 960). The renderer is the only place where ticks become samples. Nothing in the
composition depends on audio, the UI, or the visualisation.

### Why a custom renderer instead of the Web Audio graph

Web Audio's `OfflineAudioContext` would need the whole 30-minute output in memory at once (≈ 690 MB of
float stereo plus internal buffers), gives no streaming progress, offers no way to measure loudness or
true peak mid-render, and its built-in nodes (oscillators, biquads, convolver) differ subtly between
browsers. OSTINATO renders with its own pure-TypeScript block renderer in a Worker: fixed 128-sample
blocks, persistent DSP state, sample-accurate events, streaming output, real progress, cooperative
cancellation, and identical code paths in Chrome, Safari and Node (which is what lets the test suite
check the actual audio).

---

## Determinism and reproducibility

* One seed drives everything. `SeedStreams` derives an independent generator per subsystem
  (`identity`, `tempo`, `groove`, `harmony`, `motif`, `development`, `counterpoint`, `bass`, `percussion`,
  `arrangement`, `instruments`, `synthesis`, `modulation`, `spatial`, `effects`, `texture`, `humanize`,
  `transitions`, `noise`, `mastering`, `title`, `dither`) from the string
  `ostinato/v{major}/{seed}/{stream}/{sub}`, so adding a decision in one subsystem does not shift the
  random sequence of the others.
* The PRNG (cyrb128 hash → sfc32) uses 32-bit integer arithmetic only. Composition code uses only
  `+ − × ÷`, `floor/round/abs/min/max/sqrt` — no `Math.pow/exp/log/sin` — because those may differ in the
  last bit between JavaScript engines. (`midiToFreqExact` exists for that reason.)
* `Math.random` is used in exactly one place: the fallback for proposing a *new* seed when
  `crypto.getRandomValues` is unavailable. A test enforces this.
* The engine version (`ENGINE_VERSION`, currently 1.0.0) is written into the JSON and MIDI. The major
  version is part of every stream key: a major bump is the explicit statement that seeds now compose
  differently.

**Reproducibility limits (honest version):**

| Artifact | Guarantee |
|---|---|
| Composition data (DNA, harmony, motifs, arrangement, instruments, events, automation) | Exactly identical for the same seed + settings + engine major version, in any browser or Node. |
| Audio | The DSP uses floating-point transcendental functions (`Math.sin`, `exp`, `pow`, `tan`), whose last bits are not specified by ECMAScript. On the same JS engine and CPU architecture the WAV is bit-identical (tests verify this); across engines (V8 vs JavaScriptCore) it is identical within floating-point tolerance, i.e. inaudibly different, and measurements agree to well under 0.1 dB. |
| Mastering decisions | Derived from measurements of the audio, so they match whenever the audio matches; across engines they could, in rare edge cases, differ by a threshold decision. |

The renderer is also **independent of how it is driven**: output does not depend on the chunk sizes a
caller requests (tested), and re-rendering instead of storing the premaster yields the identical master
(tested).

---

## Composition engine

**Musical DNA** (`dna.ts`). Every piece first gets a profile: an ecosystem blend (a chosen character
gets ≥ 70 % weight, with optional compatible neighbours), mood axes (valence, energy, warmth, brightness,
psychedelia, dust, space), groove family, tempo (ecosystem- and groove-dependent ranges), meter (4/4,
3/4, 6/8, 5/4, 7/8 with explicit beat groupings) and swing, scale (automatic choice by valence and
brightness; pentatonics get a heptatonic parent), harmonic strategy/complexity/rhythm, primary motif
kind and register, density, space, production colour (tape, saturation, noise, detune, air, delay
feedback), repetition profile (familiarity 0.70–0.88, surprise 0.03–0.08, and a strategy:
strict loop, phase shift, evolving loop, call-and-response, accumulative), variation operators,
transition weights, opening behaviour, one or two journey shapes, and an ending strategy.

**Theory** (`theory/`). Scales are degree-addressable in any key. Chords are built diatonically with
avoid-note rules: a perfect fifth is required (except quartal stacks), no ♭9 extensions, no natural 11
over a major third, sevenths/ninths/elevenths only where they belong. Pitch classes are classified
against chords as chord tone / available tension / avoid / foreign, which melodic fitting uses on
strong beats. Voicings are found by enumerating tone subsets × inversions × close/drop-2/drop-3/open/
spread placements, scoring each (semitone and minor-ninth clashes, low-interval limits by register,
span and spacing, bass clearance, melody clashes, movement from the previous voicing, common tones,
top-line continuity, parallel motion) and choosing among the best few with seeded weights — good voice
leading without always the same answer. Chromatic notes only appear as borrowed harmonic-parent tones;
there is no arbitrary chromaticism (tested on every event).

**Harmony** (`harmony.ts`). Progressions come from strategies (static tonic colour, two-chord
oscillation, modal cycles, descending lines, slow drift, pedal points) with Markov-weighted chord
choice favouring common tones, chord-kind colour by complexity, and harmonic rhythm in bars. Each piece
gets a main progression, a contrasting one (modal excursion or reharmonisation), optionally a
development progression, and a resolution used by resolving endings.

**Motifs** (`motif.ts`, `counterpoint.ts`). The primary motif is generated by kind (cell, phrase,
arpeggio, syncopated figure, bass figure, chord gesture, textural fragment, call-and-response) from
contour shapes with gap-fill, onset selection weighted by metre, durations and accents. Development
uses 15 transformations (displacement, transposition, octave, augmentation, diminution, fragmentation,
ornament, substitution, extension, contraction, contour change, inversion, articulation, thinning,
accent shift). A similarity measure (contour LCS, interval profile, rhythm overlap, pitch set) keeps
variants recognisable (minimum similarity per context), and the motif library remembers lineage so
later sections can return to earlier ideas. A counter-motif is composed against the primary motif
(complementary rhythm, consonance on strong beats, contrary motion, no parallel perfects).

**Rhythm** (`rhythm.ts`). Eight groove families — Motorik, Dub, Organic Downtempo, Microsound, Broken,
Minimal Pulse, Beatless Pulse, Interlocking — produce per-piece patterns (with euclidean and polymetric
cycles where idiomatic) and variants. Humanisation is correlated, not random jitter: per-lane
value-noise tables give slowly drifting timing (2–15 ms scale), consistent "feel" offsets per
instrument, and velocity contours; anchors (downbeats, bass/kick) stay tighter.

**Arrangement** (`arrangement.ts`). No templates. The section plan is derived from the duration and
harmonic unit length; materials follow a grammar (stay / introduce / return) shaped by the journey.
Twelve trajectories (energy, rhythm, harmony, instrument count, motif prominence, atmosphere, width,
depth, brightness, tension, dynamics, variation) each follow their own shape with their own
correlation to energy. Instrument activity per section comes from role-specific desire scores with
hysteresis, per-instrument personality, staggered entries and exits, and floors so even a one-minute
piece reveals its core ensemble. Transitions (seamless, dropout, fill, echo throw, filter blend, swell,
breath) are chosen per boundary and realised as events and automation. The ending strategy
(dissolution, rhythmic reduction, motif return, harmonic resolution, sustained chord, textural
disappearance, final accent, atmospheric, decaying phrase, open ended, prepared fade) shapes the last
section(s); the music ends early enough for every tail (reverb decay included) to finish inside the
requested duration, and a short raised-cosine safety fade guarantees the file ends at digital silence.

---

## Sound

**Ecosystems → orchestration.** Each ecosystem is a set of weighted tendencies (tempo range, grooves,
meters, scales, harmonic strategies, motif kinds, instrument families per role, mood, production,
atmosphere, density, transitions, endings). The orchestrator picks a motif carrier, bass, percussion
kit(s), harmony bed, counter/response voices and textures, checking spectral occupancy so registers
don't pile up, and derives textures (afterimage, refraction, residue) from the motif itself.

**Synthesis** (`synth/`). 32 instrument families and 9 percussion kits, each a curated parameter space
(never unrestricted randomisation) over these algorithms:

| Algorithm | Technique |
|---|---|
| Subtractive | polyBLEP saw & pulse, polyBLAMP triangle, table sine & sub, noise; TPT state-variable filter with key tracking and envelope; ADAA saturation; PWM, vibrato with delayed onset, slow drift, glide |
| FM | two-operator FM with feedback, decaying index, optional "tine" partial; index capped per note so the strongest sidebands stay below ~16 kHz |
| Additive | up to 8 (optionally stretched) partials as rotating phasors, per-partial decay, velocity-dependent brightness, shimmer, hammer noise |
| Modal | mallet-excited bank of tuned two-pole resonators (marimba, vibraphone, kalimba, bar ratios), hardness-dependent contact |
| Karplus–Strong | fractional-delay waveguide (first-order allpass tuning, compensated loop filter), pick-position comb excitation, body resonance |
| Breath | sine partials + noise band-passed at the fundamental (normalised by bandwidth), attack chiff |
| Formant | glottal-style source through three morphing vowel formants |
| Grain / noise bed | windowed tone grains; tape hiss with motion and crackle |
| Drums | sine bodies with pitch sweeps, resonator modes, filtered noise, transients; per-hit seeded variation |

Pitched voices are tuned to A4 = 440 Hz, 12-TET; tests confirm ±3 cents with modulation disabled.
Harmonic content that would exceed Nyquist is band-limited (BLEP/BLAMP), omitted (additive and modal
partials above 17–18 kHz) or capped (FM index). The voice pool steals with a 6 ms fade, never a cut;
monophonic voices continue their envelopes legato; re-struck bars and strings damp the previous strike.

**Channel strip** (`render/channel.ts`): ADAA drive → 12/24 dB high-pass → low-pass tracking the global
brightness automation (and darkened by distance) → shelves/presence → chorus → phaser → tape (correlated
wow & flutter as a modulated delay, asymmetric saturation, HF loss) → autopan → gain (calibrated +
automation, ramped per sample) → mono-compatible M/S widener (synthetic side from the decorrelated,
high-passed mid; cancels exactly in mono) → width/pan → post-fader sends.

**Shared effects**: a tempo-synced stereo delay (ping-pong or independent, filtered and saturated
feedback with diffusion and modulation, feedback automation for echo throws) and two 8-line FDN reverbs
(near and far: Hadamard feedback, per-line decay gains, damping, modulation, pre-delay, input high-pass
and allpass diffusion). Delay output also feeds the far reverb.

**Stability & hygiene**: every recursive filter is stable by construction (TPT SVF, normalised
biquads, orthogonal FDN with gains < 1); feedback states are flushed below 1e-25 (no denormal stalls);
the renderer replaces any non-finite sample with silence and counts it (reported; the tests require 0).

---

## Mixing

Calibration (`render/calibrate.ts`) renders each instrument alone, dry, at unity gain over its own
busiest 10-second passage — the real patch, register, density and articulation — measures K-weighted
gated loudness, and sets its gain so that at full section level it sits at its role's offset relative
to the primary motif (motif 0, bass −1, rhythm anchor −3.5, chord gesture −4, counter −4.5, harmony −5,
response −5, accent −7, secondary rhythm −8, texture −11, atmosphere −13 LU). Very transient sources are
capped so no single instrument contributes peaks above −9 dBFS. A mix-bus trim then aims the dense parts
of the premaster near −20 LUFS. Per-section levels, entries/exits and transitions are automation on top
of that. Bass stays mono (side gain 0.15), lows are kept out of the widener and the reverbs.

Stems are the group buses (bass, percussion, primary motif, melodic, harmony, textures) plus one stem
for the shared effect returns. Everything after the channel strips is linear, so **the stems sum to the
premaster** (to float precision, tested).

## Mastering

Mastering is multi-stage and offline (`pipeline/pipeline.ts`, `master/`):

1. **Premaster render** (32-bit float) streamed to a spool while being analysed.
2. **Analysis**: BS.1770-4 integrated loudness (400 ms blocks, −70 LUFS absolute and −10 LU relative
   gates), short-term (3 s) and momentary (400 ms) loudness, EBU 3342 loudness range, 4× oversampled
   true peak, sample peak, RMS, crest factor, DC offset per channel, L/R balance, inter-channel
   correlation, side-to-mid ratio, octave-band spectrum, clipped and invalid samples, leading/trailing
   silence, and a 100 ms peak envelope.
3. **Decisions** (each with a reason, shown in the UI and JSON): loudness target between −14 and
   −16 LUFS adapted to energy, sparseness and loudness range; DC removal only if offset > 2·10⁻⁴;
   subsonic high-pass only if the 31 Hz band is heavy; corrective shelves/bells only for band deviations
   beyond thresholds (≈ 1.5 dB and up, capped at ±2.5 dB); gentle 1.6:1 bus compression only for dynamic
   material that would otherwise need > 3 dB of limiting. Gain is planned from the peak envelope: if
   reaching the target would need more than ~3 dB of limiting on the 99th-percentile peaks, the target is
   lowered (down to −18 LUFS for very sparse or dynamic pieces) instead of crushing the music.
4. **Master pass**: DC blocker → EQ → compressor → gain → **true-peak lookahead limiter** (detector on
   4× interpolated peaks; sliding minimum + release + moving-average gain path, which guarantees the
   ceiling with a smooth attack; latency compensated so the master stays sample-aligned and exactly the
   requested length) → **TPDF dither (±1 LSB) once**, at the 24-bit quantisation → WAV.
5. **Verification**: the exact integers written to the file are decoded and measured. If integrated
   loudness is more than 0.5 LU from target or true peak exceeds −1.0 dBTP, the master pass is re-run with
   a bounded correction (at most two corrections; upward gain changes capped at +1.5 dB). The final
   measurements are what the interface reports.

## Exports

| File | Contents |
|---|---|
| Master WAV | 48 kHz, 24-bit PCM, stereo; filename `ostinato_<title>_<key>-<scale>_<seed>.wav` |
| Composition JSON | seed, engine version, settings, title, key, DNA, harmony, motifs + lineage, instruments + patches, arrangement, all note events, automation, effects, timing, calibration, mastering decisions and every measurement of premaster and master |
| MIDI | Standard MIDI File, format 1, PPQ 960: tempo/meter/title, one track per instrument (with humanised timing), GM percussion map on channel 10, GM program hints. Synthesis, effects and automation are not representable in MIDI. The 50 ms audio lead-in is not included. |
| Stems (on request) | 48 kHz 32-bit float WAVs, sample-aligned, each exactly the master's length. Pre-mastering: they sum to the premaster, not to the master (mastering processes the sum). Shared delay/reverb returns are a separate stem. |

## Performance and memory

* Measured on the development Mac (Node 24, one core): composition 5–20 ms; calibration ≈ 1 s;
  premaster rendering ≈ 15–20× real time; a full 30-minute piece took 134 s end to end (premaster 97 s,
  mastering + verification 35 s). A 3-minute piece takes ≈ 20 s in Chrome. Times grow with polyphony
  and the number of sustained additive/subtractive voices.
* The premaster for 30 minutes is ≈ 690 MB of float audio. In the browser it is spooled to the Origin
  Private File System (disk) when available (Chrome, Safari 17+ in workers); otherwise pieces up to 15
  minutes are kept in memory in chunks, and longer pieces are simply **re-rendered** for the mastering
  pass (bit-identical by determinism) instead of stored.
* The 24-bit master (≈ 520 MB for 30 minutes) is assembled as a Blob from 16 k-frame parts, which
  browsers can page to disk. Stems are written to OPFS files when possible; for long pieces the UI warns
  about their size before rendering them.

## Browser support

Current Chrome and Safari on macOS (module workers, `Blob`, OPFS sync access handles where available,
`<audio>` WAV playback). Firefox should work but is not a target. Respects `prefers-reduced-motion`
(the playhead updates on `timeupdate` instead of every frame; no transitions).

## Testing

`npm test` runs:

* **theory** — scale definitions and degree round-trips in all keys, pentatonic parents, chord avoid-note
  rules, voicing range/spacing/chord membership, candidate variety; A4 = 440 Hz.
* **determinism** — identical compositions for identical inputs, seed normalisation, stream
  independence, a PRNG golden snapshot, and a scan forbidding `Math.random` in engine/DSP code.
* **composition** — for every character: event validity, registers, all pitches inside the melodic scale
  or its harmonic parent; section tiling and exact timing for awkward durations; motif lineage.
* **dsp** — SVF stability under extreme modulation, biquad responses, BLEP aliasing reduction, ADAA
  bounds, FDN decay rate and stability, delay stability at maximum feedback, exact mono compatibility of
  the widener.
* **synthesis** — pitch accuracy (±3 cents) for nine families across algorithms; every family and kit
  renders finite, bounded audio and releases its voices.
* **loudness** — K-weighting coefficients vs the published table, EBU 3341-style tones (−23 LUFS), gating,
  EBU 3342-style LRA, true peak of an fs/4 sine sampled at 45°, limiter ceiling and alignment.
* **render** — exact length, no invalid samples, bit-identical repeat renders, chunk-size invariance,
  silent ending, premaster headroom, stems sum to premaster, per-instrument peak cap.
* **pipeline** — seed → master WAV; the decoded file is re-measured independently (target loudness
  within 0.5 LU, true peak ≤ −1.0 dBTP, no clipping, exact length); spool vs re-render produce the
  identical master; JSON and MIDI exports.

`node tools/diversity.ts 100` composes 100 plans across keys, scales, durations and characters and
reports the spread of every major decision, near-duplicate plans, distinct motifs and note density.

`node tools/evaluate.ts` renders the fixed listening-evaluation seed set (two seeds per character plus
two unrestricted) and writes `EVALUATION.md` with measurements and a listening checklist. **The tool
does not and cannot judge how the music sounds; the checklist is for a human listener.**

## Known limitations

* **No listening has been done by the software.** Every claim it makes is a measurement. Musical
  quality has to be judged by ears; `tools/evaluate.ts` exists to make that systematic.
* Cross-engine audio is reproducible within floating-point tolerance, not bit-for-bit (see above).
* Stems exclude master processing by design, and shared reverb/delay are one stem rather than
  per-instrument wet signals.
* MIDI carries notes only — no timbre, effects or automation; percussion is mapped to approximate GM
  sounds.
* Instrument calibration measures a 10-second excerpt; instruments that change character a lot over a
  piece are balanced for their busiest passage.
* Mastering EQ decisions use octave-band heuristics, not a reference-track match; they are deliberately
  small and only applied past thresholds.
* Very long pieces in browsers without OPFS re-render the premaster for mastering (roughly doubling
  render time) and hold the master and stems in Blobs; stems for 30 minutes are several gigabytes.
* Rendering is single-threaded inside one worker.
* An instrument chosen by orchestration may stay silent in a very short piece if the arrangement never
  activates it (its calibration then reports no signal).

## Versioning

`ENGINE_VERSION` (semver) is embedded in every export. Patch releases may change audio slightly (DSP
fixes) but not compositions; minor releases may change audio; a major release changes the seed stream
namespace, i.e. seeds compose new pieces.

---

Jellyfish Lake Instruments — *Repetition. Memory. Movement. Space.*

import {
  DURATIONS, KEYS, LETTERS, REST, TIMES,
  barIssues, barLength, beatsOf, diatonic, keySignature, emptyScore, endTime, timeline, formatPitch, fromDiatonic, hasSecondVoice, keyAlterations,
  parsePitch, startOf, stringifyScore, validateScore, voiceNotes,
} from './score.js';
import { DEFAULT_ORDER, LEGACY_TOOLS, PALETTE, REQUIRED, addNewTools, hiddenTools, normalizeColors, normalizeOrder, placeTool, removeGaps, removeTool, withColor } from './panel.js';
import { TEMPO_DEFAULT, TEMPO_MAX, TEMPO_MIN, addFav, clampTempo, hasFav, normalizeFavs, removeFav, tempoName } from './tempo.js';
import { deleteBar, deleteNote, insertIndex, placeNote } from './edit.js';
import { BAR_PAD_L, BAR_PAD_R, STEP, barAt, bottomDia, hitTest, layoutScore, renderScore } from './render.js';
import { compare } from './checker.js';
import { MAX_BASE, MIN_BASE, keyFromCode, keyLayout, lookupKey } from './keyboard.js';
import { SOUNDS, SOUND_GROUPS, beep, demo, playScore, setSound, warmUp } from './audio.js';
import { LIBRARY, loadLibrary } from './library.js';

await loadLibrary(); // init.json -> LIBRARY (before any state is built)

const STORE_KEY = 'learn-music:v1';
const WHICH = ['original', 'mine'];
const LABELS = { original: 'Original', mine: 'My notes' };
const $ = (sel, root = document) => root.querySelector(sel);
const clone = (x) => JSON.parse(JSON.stringify(x));
const BUILD = '2026-11-15.6';
const PIANO_W_MIN = 20; // narrowest / widest white key of the piano board (pinch changes it)
const PIANO_W_MAX = 100;
const PIANO_BAR_SHRINK = 0.7; // one-bar view: scale of the bar while the keyboard is shown
$('#build').textContent = `build ${BUILD}`;
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 4;
// split sizes of the one-bar view: a fraction of a whole note (key = its denominator)
const GRIDS = [['1', '1'], ['2', '1/2'], ['4', '1/4'], ['8', '1/8'], ['16', '1/16'], ['3', '1/3'], ['6', '1/6']];
const MAX_BARS = 5; // the 'bars per line' option of the full-screen board
const BOARD_ROOM = 360; // empty staff after the last note on the full-screen board
const landscapeMQ = matchMedia('(orientation: landscape) and (max-height: 600px)'); // a phone held sideways
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- state ----------

function validLib(lib) {
  const exercises = LIBRARY[lib?.piece]?.exercises;
  return exercises?.[lib.ex] ? { piece: lib.piece, ex: lib.ex } : { piece: 0, ex: 0 };
}

function loadSaved() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY));
    const o = validateScore(raw?.original);
    const m = validateScore(raw?.mine);
    if (o.ok && m.ok) return { original: o.score, mine: m.score, hideOriginal: !!raw.hideOriginal, lib: raw.lib, octave: raw.octave, zoom: raw.zoom, grid: raw.grid, piano: raw.piano, pianoW: raw.pianoW, pianoPos: raw.pianoPos, sound: raw.sound, panel: raw.panel, panelColors: raw.panelColors, panelSeen: raw.panelSeen, tempoFavs: raw.tempoFavs };
  } catch {}
  return null;
}

const saved = loadSaved();
const state = {
  original: saved?.original ?? { ...clone(LIBRARY[0].exercises[0].score), tempo: TEMPO_DEFAULT },
  mine: saved?.mine ?? emptyScore({ title: 'My notes', tempo: TEMPO_DEFAULT }),
  hideOriginal: saved?.hideOriginal ?? false,
  zoom: Number.isFinite(saved?.zoom) ? clamp(saved.zoom, ZOOM_MIN, ZOOM_MAX) : innerWidth < 640 ? 0.65 : 1, // scale of the notes: the staff is laid out at width / zoom
  lib: validLib(saved?.lib), // which piece / exercise of the library the Original came from
  full: false, // full screen: only the staves and a tool column on the right
  octave: Number.isInteger(saved?.octave) ? clamp(saved.octave, MIN_BASE, MAX_BASE) : 3, // octave of the keyboard's bottom row
  target: 'mine', // which score the toolbar / note list / JSON edit
  dur: 'q',
  dot: false,
  acc: 'auto', // auto = follow key signature
  accLock: false, // true = the accidental stays on for every following note
  rest: false,
  erase: false, // eraser on: tapping deletes
  eraseMode: 'note', // 'note' or 'bar'
  pinned: false, // full screen: position and scale of the board are fixed
  piano: saved?.piano === true, // the piano keys along the bottom
  pianoW: Number.isFinite(saved?.pianoW) ? clamp(saved.pianoW, PIANO_W_MIN, PIANO_W_MAX) : 40, // width of a white key in px
  pianoPos: Number.isFinite(saved?.pianoPos) ? saved.pianoPos : null, // where the keys were scrolled to, in white keys from the left (null: around middle C)
  sound: SOUNDS.some((s) => s.id === saved?.sound) ? saved.sound : 'recorded', // instrument (see SOUNDS in voices.js)
  panel: normalizeOrder(saved?.panel), // layout of the full-screen tool panel (see panel.js)
  panelColors: normalizeColors(saved?.panelColors), // icon colour of tools on the panel: { toolId: '#rrggbb' }
  panelSeen: [], // the tools this layout already knew about (so a tool hidden on purpose stays hidden, a new one is added)
  tempoFavs: normalizeFavs(saved?.tempoFavs), // favourite speeds (BPM)
  barsPerLine: saved?.barsPerLine === MAX_BARS ? MAX_BARS : 0, // full screen: 0 = one endless line sideways, 5 = at most 5 bars on a line, the lines going down
  barView: false, // full screen: one bar fills the screen, split by dotted lines to put notes on
  barIndex: 0, // which bar the one-bar view shows (zero-based)
  grid: GRIDS.some(([k]) => k === saved?.grid) ? saved.grid : '4',
  selected: null, // { which, voice, index }
  voiceChoice: null, // 1 or 2 once a voice is picked by hand: only that voice is selected, navigated and edited; null = automatic
  cursor: null, // where the next note goes: { voice, t } in beats; null = after the last note of voice 1
  result: null,
  playing: null, // { which, stop }
};
{
  const seen = Array.isArray(saved?.panelSeen) ? saved.panelSeen : saved?.panel ? LEGACY_TOOLS : DEFAULT_ORDER;
  const joined = addNewTools(state.panel, seen);
  const changed = JSON.stringify(joined.order) !== JSON.stringify(state.panel) || !Array.isArray(saved?.panelSeen);
  state.panel = joined.order;
  state.panelSeen = joined.seen;
  if (changed && saved) queueMicrotask(() => persist()); // write the migrated layout back (persist is defined further down)
}
const layouts = { original: null, mine: null };

function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ original: state.original, mine: state.mine, hideOriginal: state.hideOriginal, lib: state.lib, octave: state.octave, zoom: state.zoom, grid: state.grid, piano: state.piano, pianoW: state.pianoW, pianoPos: state.pianoPos, sound: state.sound, panel: state.panel, panelColors: state.panelColors, panelSeen: state.panelSeen, tempoFavs: state.tempoFavs, barsPerLine: state.barsPerLine }));
  } catch {}
}

const history = [];
const future = []; // undone snapshots, for redo
const snapshot = () => JSON.stringify({ original: state.original, mine: state.mine });

/** Every score change goes through here: undo snapshot, drop stale check result, save, redraw. */
function commit(mutator) {
  history.push(snapshot());
  if (history.length > 100) history.shift();
  future.length = 0;
  mutator();
  state.result = null;
  persist();
  render();
}

function undo() {
  const prev = history.pop();
  if (!prev) return;
  future.push(snapshot());
  Object.assign(state, JSON.parse(prev), { result: null, selected: null, cursor: null });
  persist();
  render();
}

function redo() {
  const next = future.pop();
  if (!next) return;
  history.push(snapshot());
  Object.assign(state, JSON.parse(next), { result: null, selected: null, cursor: null });
  persist();
  render();
}

// ---------- pitch helpers ----------

function accidentalFor(score, letter) {
  if (state.acc === 'auto') return keyAlterations(score.key)[letter] ?? 0;
  return state.acc === '#' ? 1 : state.acc === 'b' ? -1 : 0;
}

function pitchFromDia(score, dia) {
  const d = clamp(dia, 0, 8 * 7 + 6);
  const letter = LETTERS[d % 7];
  return formatPitch(fromDiatonic(d, accidentalFor(score, letter)));
}

const pitchFromStep = (score, step) => pitchFromDia(score, bottomDia(score.clef) + step);

const EPS = 1e-9;
const notesOf = (which, voice) => voiceNotes(state[which], voice);
const activeVoice = () => state.cursor?.voice ?? 1;
const cursorTime = (which = state.target) => (state.cursor ? state.cursor.t : endTime(state[which].notes));

function selectedNote() {
  const sel = state.selected;
  return sel ? notesOf(sel.which, sel.voice)[sel.index] ?? null : null;
}

/** Select a note. Going back onto existing notes puts the cursor beside them: new notes go in voice 2. */
function select(which, voice, index) {
  const notes = notesOf(which, voice);
  if (strict()) state.voiceChoice = voice;
  state.selected = { which, voice, index };
  state.target = which;
  state.cursor = { voice: strict() ? voice : 2, t: startOf(notes, index) };
  if (notes[index]) beep(notes[index].pitch);
  render();
}

const strict = () => state.voiceChoice !== null;

/** Start times (beats) where a note begins in either voice, ascending. */
function slotTimes(score) {
  const all = [...timeline(score.notes), ...timeline(score.voice2)].map((x) => x.start);
  return [...new Set(all.map((x) => Math.round(x * 1000)))].sort((a, b) => a - b).map((x) => x / 1000);
}

/** With a voice picked by hand, the selection is the note of that voice that starts at the cursor (if any). */
function syncSelection() {
  const which = state.target;
  const v = activeVoice();
  const t = cursorTime(which);
  const i = timeline(notesOf(which, v)).findIndex((x) => Math.abs(x.start - t) < EPS);
  state.selected = i >= 0 ? { which, voice: v, index: i } : null;
}

function setCursorTime(v, t) {
  const score = state[state.target];
  state.cursor = v === 1 && t >= endTime(score.notes) - EPS ? null : { voice: v, t };
  syncSelection();
  render();
}

/** Step the cursor to the previous / next moment where something starts (both voices count). */
function moveBySlot(dir) {
  const t = cursorTime();
  const times = slotTimes(state[state.target]);
  const next = dir < 0 ? [...times].reverse().find((x) => x < t - EPS) : times.find((x) => x > t + EPS);
  if (next === undefined) return dir > 0 ? goToEnd(activeVoice()) : undefined;
  setCursorTime(activeVoice(), next);
}

/**
 * Move the place where the next note goes one step. In the one-bar view a step is one split (dotted line) and may
 * cross into the neighbouring bar; otherwise it is the previous / next moment where a note starts.
 */
function stepPosition(dir) {
  if (!(state.full && state.barView)) return moveBySlot(dir);
  const which = state.target;
  const L = barLength(state[which]);
  const step = gridBeats();
  const t = clamp(Math.round(cursorTime(which) / step + dir) * step, 0, barCount() * L - step);
  state.cursor = { voice: activeVoice(), t };
  syncSelection();
  state.barIndex = Math.floor(t / L + EPS);
  render();
}

/** Put the place for the next note behind the last note of the active voice. */
function positionAtEnd() {
  goToEnd(activeVoice());
  if (state.barView) state.barIndex = clamp(Math.floor(cursorTime() / barLength(state[state.target]) + EPS), 0, barCount() - 1);
  render();
}

/** After a note is entered: select it and move the cursor behind it. `insert` keeps voice 1 in insert mode. */
/** A sharp / flat / natural is used up by the note it was entered with, unless the lock is on. */
function spendAccidental(note) {
  if (note.pitch !== REST && !state.accLock) state.acc = 'auto';
}

function afterEnter(which, voice, index, insert = false) {
  spendAccidental(notesOf(which, voice)[index]);
  const notes = notesOf(which, voice);
  const t = startOf(notes, index) + beatsOf(notes[index]);
  state.selected = { which, voice, index };
  state.cursor = voice === 1 && t >= endTime(state[which].notes) - EPS ? null : { voice, t, ...(insert && { insert: true }) };
}

/**
 * The time the user is working at: in the one-bar view the bar on the screen (the cursor if it is in that bar, else its
 * start), otherwise the cursor, or the end of the first voice. Switching voice keeps the user here, not at the start.
 */
function focusTime(which) {
  if (state.full && state.barView) {
    const L = barLength(state[which]);
    const from = state.barIndex * L;
    const t = state.cursor?.t;
    return t !== undefined && t >= from - EPS && t < from + L - EPS ? t : from;
  }
  if (state.full && !state.cursor && !state.selected && layouts[which]?.slots.length) {
    // the scrolling board with nothing picked: the bar in the middle of the screen
    const wx = (boardView().w / 2 - board.x) / state.zoom;
    const nearest = layouts[which].slots.reduce((b, sl) => (Math.abs(sl.x - wx) < Math.abs(b.x - wx) ? sl : b));
    const L = barLength(state[which]);
    return Math.floor(nearest.t / L + EPS) * L;
  }
  return cursorTime(which);
}

/** Pick a voice by hand: from now on only that voice is selected and edited. */
function setVoice(v) {
  const which = state.target;
  const score = state[which];
  state.voiceChoice = v;
  if (v === 2) state.cursor = { voice: 2, t: focusTime(which) };
  else {
    const t = focusTime(which);
    state.cursor = t >= endTime(score.notes) - EPS ? null : { voice: 1, t };
  }
  syncSelection();
  render();
}

// ---------- DOM: cards ----------

const cards = {};

function buildCards() {
  const tpl = $('#card-tpl');
  for (const which of WHICH) {
    const root = tpl.content.firstElementChild.cloneNode(true);
    root.dataset.which = which;
    root.dataset.label = LABELS[which];
    $('.label', root).textContent = LABELS[which];
    for (const el of root.querySelectorAll('[data-only]')) if (el.dataset.only !== which) el.remove();

    $('[data-meta=clef]', root).innerHTML = ['treble', 'bass'].map((c) => `<option>${c}</option>`).join('');
    $('[data-meta=key]', root).innerHTML = Object.keys(KEYS).map((k) => `<option>${k}</option>`).join('');
    $('[data-meta=time]', root).innerHTML = TIMES.map((t) => `<option>${t}</option>`).join('');
    // the note-entry toolbar lives on the card where the notes are written
    if (which === 'mine') $('header', root).after($('.toolbar'));
    $('#cards').append(root);
    cards[which] = { root, staff: $('.staff', root), lint: $('.lint', root) };

    root.addEventListener('click', (e) => {
      if (e.target.closest('button, select, input') || isHidden(which)) return;
      if (state.target !== which) {
        state.target = which;
        state.selected = null;
        state.cursor = null;
        state.voiceChoice = null;
        render();
      }
    });
    cards[which].staff.addEventListener('click', (e) => onStaffClick(which, e));
    bindPinch(cards[which].staff);
    cards[which].staff.addEventListener('mousemove', (e) => onStaffMove(which, e));
    cards[which].staff.addEventListener('mouseleave', () => $('.ghost', cards[which].staff)?.remove());

    root.addEventListener('change', (e) => {
      const meta = e.target.dataset.meta;
      if (meta) {
        const value = meta === 'tempo' ? clamp(Number(e.target.value) || 90, 20, 300) : e.target.value;
        commit(() => {
          state[which][meta] = value;
        });
      }
    });
    root.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'play') togglePlay(which);
      if (act === 'hide') toggleHideOriginal();
    });
  }
}

// ---------- library: pick a piece, then an exercise to copy below ----------

/** Put an exercise in the Original and start an empty "My notes" with the same clef, key and time. */
function loadExercise(piece, ex) {
  const o = LIBRARY[piece].exercises[ex].score;
  commit(() => {
    const speed = state.mine.tempo; // the chosen speed stays, whatever tempo the exercise was written in
    state.lib = { piece, ex };
    state.original = { ...clone(o), tempo: speed };
    state.mine = emptyScore({ title: 'My notes', clef: o.clef, key: o.key, time: o.time, tempo: speed });
    state.selected = null;
    state.cursor = null;
    state.voiceChoice = null;
    state.target = 'mine';
    state.octave = o.clef === 'bass' ? 2 : 3;
  });
}

const exerciseLabel = (e) => e.label ?? e.name;

function buildLibrary() {
  $('#lib-piece').innerHTML = LIBRARY.map((p, i) => `<option value="${i}">${p.title}</option>`).join('');
  $('#lib-piece').addEventListener('change', (e) => loadExercise(Number(e.target.value), 0));
  $('#lib-exercise').addEventListener('change', (e) => loadExercise(state.lib.piece, Number(e.target.value)));
  $('#lib-prev').addEventListener('click', () => stepExercise(-1));
  $('#lib-next').addEventListener('click', () => stepExercise(1));
}

function stepExercise(dir) {
  const { piece, ex } = state.lib;
  const next = ex + dir;
  if (LIBRARY[piece].exercises[next]) loadExercise(piece, next);
}

function renderLibrary() {
  const { piece, ex } = state.lib;
  const exercises = LIBRARY[piece].exercises;
  $('#lib-piece').value = piece;
  $('#lib-exercise').innerHTML = exercises.map((e, i) => `<option value="${i}">${exerciseLabel(e)}</option>`).join('');
  $('#lib-exercise').value = ex;
  $('#lib-prev').disabled = ex === 0;
  $('#lib-next').disabled = ex === exercises.length - 1;
  $('#lib-count').textContent = `${ex + 1} of ${exercises.length}`;
  $('#zoom-reset').textContent = `${Math.round(state.zoom * 100)}%`;
  $('#zoom-out').disabled = state.zoom <= ZOOM_MIN;
  $('#zoom-in').disabled = state.zoom >= ZOOM_MAX;
  // a composition that is a single piece needs no exercise picker
  $('#lib-exercise').hidden = $('#lib-prev').hidden = $('#lib-next').hidden = exercises.length < 2;
}

function toggleHideOriginal() {
  state.hideOriginal = !state.hideOriginal;
  persist();
  render();
}

// on a phone the original's Play and Hide / Show live in the top bar (the card's own buttons are hidden by CSS)
$('#top-play').addEventListener('click', () => togglePlay('original'));
$('#top-hide').addEventListener('click', toggleHideOriginal);
function renderTop() {
  $('#top-play').textContent = state.playing?.which === 'original' ? '\u25A0' : '\u25B6';
  $('#top-hide').setAttribute('aria-pressed', String(state.hideOriginal));
  $('#top-hide').title = state.hideOriginal ? 'Show the original' : 'Hide the original';
}

function isHidden(which) {
  return which === 'original' && state.hideOriginal && state.target !== 'original' && !state.result;
}

function renderCard(which) {
  const { root, staff, lint } = cards[which];
  const score = state[which];
  root.classList.toggle('active', state.target === which);

  for (const el of root.querySelectorAll('[data-meta]')) {
    if (document.activeElement !== el) el.value = score[el.dataset.meta];
  }
  const play = $('[data-act=play]', root);
  play.textContent = state.playing?.which === which ? '■ Stop' : '▶ Play';
  const hide = $('[data-act=hide]', root);
  if (hide) hide.textContent = state.hideOriginal ? 'Show' : 'Hide original';

  const hidden = isHidden(which);
  root.classList.toggle('collapsed', hidden);
  if (hidden) {
    layouts[which] = null;
    staff.innerHTML = '';
    lint.innerHTML = '';
    return;
  }
  const status = state.result ? (which === 'mine' ? state.result.byMine : state.result.byOriginal) : {};
  const selected = state.selected?.which === which ? state.selected : null;
  const cursor = state.target === which ? { voice: activeVoice(), t: cursorTime(which) } : null;
  const dim = state.target === which && strict() && score.voice2.length ? 3 - state.voiceChoice : null;
  if (state.full && state.barView) {
    // one bar, stretched over the whole screen at a fixed size; notes keep their real index (base)
    const { slice, base, from } = sliceBar(which, state.barIndex);
    const L = barLength(score);
    const cur = cursor && cursor.t - from >= -EPS && cursor.t - from <= L + EPS ? { voice: cursor.voice, t: cursor.t - from } : null;
    const bar = state.target === which ? { length: L, size: gridBeats() } : null;
    const { svg, layout } = renderScore(slice, { width: barGeo.W, wrap: true, stretch: true, plain: true, timed: true, bare: true, status, selected, cursor: cur, dim, base, bar });
    staff.classList.remove('h-scroll');
    const svgEl = putSvg(staff, svg);
    svgEl.style.width = `${Math.round(layout.width * barGeo.s)}px`;
    svgEl.style.height = `${Math.round(layout.height * barGeo.s)}px`;
    layout.from = from;
    layouts[which] = layout;
    lint.innerHTML = '';
    return;
  }
  const horizontal = isHorizontal();
  let width = Math.max(220, Math.round((staff.clientWidth || 860) / state.zoom));
  // sideways: both staves are as long as the longer one, so they scroll together without clamping
  if (horizontal) for (const w of WHICH) if (!isHidden(w)) width = Math.max(width, Math.ceil(layoutScore(state[w], 0, false).width));
  // full screen: a board with fixed coordinates. Its size depends on the music only (never on the window or the
  // zoom), so the start and the end of the staves stay where they are while you pan and scale.
  const maxBars = state.full ? state.barsPerLine : 0;
  if (state.full) width = Math.max(...WHICH.map((w) => Math.ceil(layoutScore(state[w], 0, false, false, false, { maxBars }).width))) + BOARD_ROOM;
  const { svg, layout } = renderScore(score, { width, wrap: !horizontal, status, selected, cursor, dim, fill: state.full, maxBars });
  const scrollLeft = staff.scrollLeft;
  staff.classList.toggle('h-scroll', horizontal && !state.full);
  const svgEl = putSvg(staff, svg);
  if (state.full) {
    svgEl.style.width = `${Math.round(layout.width)}px`;
    svgEl.style.height = `${Math.round(layout.height)}px`;
  } else if (horizontal) svgEl.style.width = `${Math.round(layout.width * state.zoom)}px`; // one endless staff at its natural size times the zoom
  staff.scrollLeft = scrollLeft;
  if (state.target === which) {
    if (state.full) keepInBoard(staff);
    else if (horizontal) keepInView(staff);
  }
  layouts[which] = layout;
  lint.innerHTML = barIssues(score).map((i) => `<li>${i.message}</li>`).join('');
}

// ---------- one-bar view ----------

const gridBeats = () => 4 / Number(state.grid);

/** Number of bars to page through: those with music, plus one empty bar to carry on in. */
function barCount() {
  return Math.max(...WHICH.map((w) => Math.max(1, Math.ceil(Math.max(endTime(state[w].notes), endTime(state[w].voice2)) / barLength(state[w]) - EPS)))) + 1;
}

/** One bar of a score as a score of its own, and the index of its first note in each voice. */
function sliceBar(which, k) {
  const score = state[which];
  const L = barLength(score);
  const from = k * L;
  const slice = { ...score, notes: [], voice2: [] };
  const base = { 1: 0, 2: 0 };
  for (const [key, v] of [['notes', 1], ['voice2', 2]]) {
    const notes = voiceNotes(score, v);
    const times = timeline(notes);
    const idx = notes.map((_, i) => i).filter((i) => times[i].start >= from - EPS && times[i].start < from + L - EPS);
    base[v] = idx[0] ?? 0;
    slice[key] = idx.map((i) => notes[i]);
  }
  return { slice, base, from };
}

/** Width of the bar in layout units and the scale at which it fills the screen (all shown staves fit). */
function barGeometry() {
  const v = boardView();
  const availW = v.w - 6;
  const shown = WHICH.filter((w) => !isHidden(w));
  const availH = (v.h - 4) / Math.max(1, shown.length) - 22; // minus the label above each staff
  // the bar must fit whole: beats are equally wide, so the closest two starts (or dotted lines) need ~24 units
  const gaps = [gridBeats()];
  let head = 0;
  let L = 0;
  for (const w of shown) {
    const { slice } = sliceBar(w, state.barIndex);
    const starts = [...new Set([1, 2].flatMap((v) => timeline(voiceNotes(slice, v)).map((x) => Math.round(x.start * 1000))))].sort((x, y) => x - y);
    for (let i = 1; i < starts.length; i++) gaps.push((starts[i] - starts[i - 1]) / 1000);
    head = Math.max(head, keySignature(state[w].key).letters.length * 10 + 12);
    L = Math.max(L, barLength(state[w]));
  }
  const natural = Math.max(230, head + BAR_PAD_L + BAR_PAD_R + (L * 24) / Math.min(...gaps));
  let sc = Math.min(2.4, availW / natural);
  const heightAt = (W) => Math.max(...shown.map((w) => layoutScore(sliceBar(w, state.barIndex).slice, W, true, false, true, { timed: true, bare: true }).height));
  sc = Math.min(sc, availH / heightAt(availW / sc));
  if (state.piano) sc *= PIANO_BAR_SHRINK; // the music keyboard is open: a smaller bar, so it sits clear above the keys
  return { W: availW / sc, s: sc };
}

function stepBar(d) {
  state.barIndex = clamp(state.barIndex + d, 0, barCount() - 1);
  render();
}

const nearestGrid = (which, x) => layouts[which].grid.reduce((b, g) => (Math.abs(g.x - x) < Math.abs(b.x - x) ? g : b));

/**
 * Put a rendered staff into its card. An unchanged drawing (the original while you write) is left alone, and a changed
 * one is swapped inside the same <svg> element: no new element, so nothing flashes when a note is added.
 */
const drawn = new WeakMap();
function putSvg(staff, svg) {
  const old = $('svg', staff);
  if (old && drawn.get(staff) === svg) return old;
  drawn.set(staff, svg);
  const next = document.createElement('template');
  next.innerHTML = svg;
  const fresh = next.content.firstElementChild;
  if (!old) {
    staff.replaceChildren(fresh);
    return fresh;
  }
  old.replaceChildren(...fresh.childNodes);
  for (const a of ['viewBox', 'aria-label']) old.setAttribute(a, fresh.getAttribute(a));
  return old;
}

// ---------- DOM: staff interaction ----------

function svgPoint(svg, e) {
  const pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse());
}

function onStaffClick(which, e) {
  if (state.target !== which || !layouts[which] || Date.now() - gestureEnd < 350) return;
  const noteEl = e.target.closest('[data-i]');
  if (state.erase) return eraseAt(which, e, noteEl);
  // in the one-bar view a tap on a rest puts a note there (like on empty staff); a tap on a note selects it
  const onRest = state.barView && noteEl && notesOf(which, Number(noteEl.dataset.v))[Number(noteEl.dataset.i)]?.pitch === REST;
  if (noteEl && !onRest) {
    const v = Number(noteEl.dataset.v);
    const i = Number(noteEl.dataset.i);
    // a voice picked by hand: notes of the other voice are not selected, a click just moves the cursor there
    if (strict() && v !== state.voiceChoice) return setCursorTime(state.voiceChoice, startOf(notesOf(which, v), i));
    return select(which, v, i);
  }

  const score = state[which];
  const pt = svgPoint($('svg', cards[which].staff), e);
  const hit = hitTest(layouts[which], pt.x, pt.y);
  const note = { pitch: state.rest ? REST : pitchFromStep(score, hit.step), dur: state.dur, ...(state.dot && { dot: true }) };
  const voice = activeVoice();
  const notes = notesOf(which, voice);
  // one-bar view: the nearest dotted line decides the time, and the note replaces what sounds there (any voice)
  const exact = state.barView;
  const t = exact ? layouts[which].from + nearestGrid(which, pt.x).t : hit.t;
  commit(() => {
    let index;
    if (voice === 1 && !exact) {
      index = insertIndex(notes, t); // first voice: later notes move right
      notes.splice(index, 0, note);
    } else {
      index = placeNote(notes, t, note, voice === 2); // replaces what sounds there; the second voice pads with invisible rests
    }
    afterEnter(which, voice, index, voice === 1 && !exact);
    if (exact) {
      // carry on in the bar where the note starts, or in the next one once it is full
      const L = barLength(score);
      let k = Math.floor(t / L + EPS);
      if (t + beatsOf(note) >= (k + 1) * L - EPS) k++;
      state.barIndex = k;
    }
  });
  beep(note.pitch);
}

function eraseAt(which, e, noteEl) {
  if (state.eraseMode === 'note') {
    if (!noteEl) return;
    const v = Number(noteEl.dataset.v);
    const i = Number(noteEl.dataset.i);
    commit(() => {
      deleteNote(notesOf(which, v), i, v === 2);
      state.selected = null;
      state.cursor = null;
    });
    return;
  }
  const pt = state.barView ? null : svgPoint($('svg', cards[which].staff), e);
  const bar = state.barView ? state.barIndex : barAt(layouts[which], pt.x, pt.y);
  if (bar < 0) return;
  commit(() => {
    deleteBar(state[which], bar);
    state.selected = null;
    state.cursor = null;
    state.voiceChoice = null;
  });
}

function onStaffMove(which, e) {
  const staff = cards[which].staff;
  $('.ghost', staff)?.remove();
  if (state.erase || state.target !== which || !layouts[which] || e.target.closest('[data-i]')) return;
  const svg = $('svg', staff);
  const pt = svgPoint(svg, e);
  const hit = hitTest(layouts[which], pt.x, pt.y);
  const label = state.rest ? 'rest' : pitchFromStep(state[which], hit.step);
  const gx = state.barView ? nearestGrid(which, pt.x).x : pt.x;
  const head = state.rest ? '' : `<ellipse cx="${gx}" cy="${hit.y}" rx="6.4" ry="4.6" transform="rotate(-20 ${gx} ${hit.y})"/>`;
  svg.insertAdjacentHTML('beforeend', `<g class="ghost">${head}<text x="${gx + 12}" y="${hit.y - 8}">${label}</text></g>`);
}



// ---------- sound picker ----------

const soundName = (id) => SOUNDS.find((v) => v.id === id)?.name ?? '';

function buildSoundModal() {
  $('#sound-list').innerHTML = SOUND_GROUPS.map(
    (g) =>
      `<h3>${g.name}</h3>` +
      g.sounds
        .map(
          (v) =>
            `<div class="sm-row" data-id="${v.id}">` +
            `<button class="icon sm-play" data-play="${v.id}" title="Listen" aria-label="Listen: ${v.name}">&#9654;</button>` +
            `<button class="sm-pick" data-pick="${v.id}"><span>${v.name}</span><span class="sm-tick">&#10003;</span></button>` +
            `</div>`
        )
        .join('')
  ).join('');
  $('#sound-open').addEventListener('click', openSoundModal);
  $('#sound-close').addEventListener('click', closeSoundModal);
  $('#sound-modal').addEventListener('click', (e) => {
    if (e.target.id === 'sound-modal') return closeSoundModal(); // the backdrop
    const play = e.target.closest('[data-play]')?.dataset.play;
    const pick = e.target.closest('[data-pick]')?.dataset.pick;
    if (play) {
      demo(play); // listen without choosing
      for (const b of document.querySelectorAll('.sm-play')) b.classList.toggle('on', b.dataset.play === play);
    } else if (pick) {
      state.sound = pick;
      setSound(pick);
      persist();
      renderSoundButton();
      demo(pick);
      closeSoundModal();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#sound-modal').hidden) closeSoundModal();
  });
  renderSoundButton();
}

function renderSoundButton() {
  $('#sound-name').textContent = soundName(state.sound);
  for (const row of document.querySelectorAll('.sm-row')) row.classList.toggle('current', row.dataset.id === state.sound);
}

function openSoundModal() {
  renderSoundButton();
  $('#sound-modal').hidden = false;
  document.body.classList.add('modal-open');
  $('.sm-row.current')?.scrollIntoView({ block: 'center' });
}

function closeSoundModal() {
  $('#sound-modal').hidden = true;
  document.body.classList.remove('modal-open');
  for (const b of document.querySelectorAll('.sm-play')) b.classList.remove('on');
}

// ---------- piano board ----------
// 88 keys (A0 to C8) along the bottom. One finger drags the keys sideways (with a little momentum), two fingers
// pinch to change the key width; a tap enters that pitch, with the length chosen in the toolbar.

const WHITE_ORDER = [0, 2, 4, 5, 7, 9, 11]; // pitch classes of the white keys, C to B
const isBlack = (m) => ![0, 2, 4, 5, 7, 9, 11].includes(m % 12);
const pianoEl = $('#piano');
const keysEl = $('#piano-keys');
let whiteIndexOf = {}; // midi -> position among the white keys (a black key: the white key on its left)

function buildPiano() {
  let white = 0;
  let html = '';
  for (let m = 21; m <= 108; m++) {
    if (isBlack(m)) {
      html += `<div class="pkey black" data-midi="${m}" style="left: calc(var(--kw) * ${white - 1 + 0.68})"></div>`;
      whiteIndexOf[m] = white - 1;
    } else {
      const label = m % 12 === 0 ? `<span>C${Math.floor(m / 12) - 1}</span>` : '';
      html += `<div class="pkey white" data-midi="${m}" style="left: calc(var(--kw) * ${white})">${label}</div>`;
      whiteIndexOf[m] = white;
      white++;
    }
  }
  keysEl.innerHTML = html;
  keysEl.style.width = `calc(var(--kw) * ${white})`;
  applyPianoWidth();
}

function applyPianoWidth() {
  pianoEl.style.setProperty('--kw', `${state.pianoW}px`);
}

/** Show the keys where they were last left; the first time, the middle of the keyboard (around middle C). */
function placePiano() {
  pianoEl.scrollLeft = state.pianoPos === null ? whiteIndexOf[60] * state.pianoW - pianoEl.clientWidth / 2 : state.pianoPos * state.pianoW;
}

/** A tapped key becomes a note: white keys as they are, black keys as sharps (flats in a flat key). */
function pianoNote(m) {
  const octave = Math.floor(m / 12) - 1;
  const pc = m % 12;
  const at = WHITE_ORDER.indexOf(pc);
  if (at >= 0) return formatPitch({ letter: LETTERS[at], acc: 0, octave });
  const flat = keySignature(state[state.target].key).acc < 0;
  return flat
    ? formatPitch({ letter: LETTERS[WHITE_ORDER.indexOf(pc + 1)], acc: -1, octave })
    : formatPitch({ letter: LETTERS[WHITE_ORDER.indexOf(pc - 1)], acc: 1, octave });
}

function bindPiano() {
  const ptrs = new Map();
  let drag = null;
  let pinch = null;
  let coast = 0;
  const down = (el, on) => el?.classList.toggle('down', on);
  const mid = () => {
    const [a, b] = [...ptrs.values()];
    return { x: (a.x + b.x) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  pianoEl.addEventListener('pointerdown', (e) => {
    cancelAnimationFrame(coast);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, key: e.target.closest('.pkey') });
    if (ptrs.size === 1) {
      drag = { id: e.pointerId, moved: 0, vx: 0, t: e.timeStamp };
      down(ptrs.get(e.pointerId).key, true);
    } else if (ptrs.size === 2) {
      for (const p of ptrs.values()) down(p.key, false);
      const m = mid();
      const box = pianoEl.getBoundingClientRect();
      drag = null;
      // the key under the middle of the two fingers stays where it is while the width changes
      pinch = { d: m.d, w: state.pianoW, anchor: (pianoEl.scrollLeft + m.x - box.left) / state.pianoW, cx: m.x - box.left };
    }
  });

  pianoEl.addEventListener('pointermove', (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    p.x = e.clientX;
    p.y = e.clientY;
    if (ptrs.size === 2 && pinch?.d) {
      const m = mid();
      state.pianoW = clamp(pinch.w * (m.d / pinch.d), PIANO_W_MIN, PIANO_W_MAX);
      applyPianoWidth();
      pianoEl.scrollLeft = pinch.anchor * state.pianoW - pinch.cx;
      gestureEnd = Date.now();
    } else if (drag?.id === e.pointerId) {
      drag.moved += Math.abs(dx);
      if (drag.moved < 8) return; // still a tap
      down(p.key, false);
      pianoEl.scrollLeft -= dx;
      const dt = Math.max(1, e.timeStamp - drag.t);
      drag.vx = 0.8 * drag.vx + 0.2 * (dx / dt);
      drag.t = e.timeStamp;
    }
  });

  const up = (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    ptrs.delete(e.pointerId);
    down(p.key, false);
    if (pinch) {
      if (ptrs.size < 2) {
        pinch = null;
        state.pianoW = Math.round(state.pianoW);
        persist();
        // the finger left over carries on as a drag, not as a tap
        const rest = [...ptrs.keys()][0];
        drag = rest === undefined ? null : { id: rest, moved: 99, vx: 0, t: e.timeStamp };
      }
      return;
    }
    if (drag?.id !== e.pointerId) return;
    if (drag.moved < 8 && e.type === 'pointerup' && p.key) {
      pianoKey(Number(p.key.dataset.midi)); // a tap
    } else if (drag.moved >= 8 && e.timeStamp - drag.t < 80 && Math.abs(drag.vx) > 0.15) {
      let v = drag.vx;
      const step = () => {
        if (Math.abs(v) < 0.02) return;
        pianoEl.scrollLeft -= v * 16;
        v *= 0.95;
        coast = requestAnimationFrame(step);
      };
      step();
    }
    drag = null;
  };
  pianoEl.addEventListener('pointerup', up);
  pianoEl.addEventListener('pointercancel', up);
  let remember = 0;
  pianoEl.addEventListener(
    'scroll',
    () => {
      clearTimeout(remember);
      remember = setTimeout(() => {
        if (pianoEl.hidden || !pianoEl.clientWidth) return;
        state.pianoPos = pianoEl.scrollLeft / state.pianoW;
        persist();
      }, 250);
    },
    { passive: true }
  );

  pianoEl.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (e.ctrlKey) {
        const box = pianoEl.getBoundingClientRect();
        const cx = e.clientX - box.left;
        const anchor = (pianoEl.scrollLeft + cx) / state.pianoW;
        state.pianoW = clamp(state.pianoW * Math.exp(-e.deltaY * 0.01), PIANO_W_MIN, PIANO_W_MAX);
        applyPianoWidth();
        pianoEl.scrollLeft = anchor * state.pianoW - cx;
        persist();
      } else pianoEl.scrollLeft += e.deltaX || e.deltaY;
    },
    { passive: false }
  );
}

function pianoKey(m) {
  insertNote({ pitch: pianoNote(m), ...durationOf() });
}

buildPiano();
bindPiano();

// ---------- note keyboard ----------

const ACC_SIGN = { '-1': '\u266D', 0: '', 1: '\u266F' };

/**
 * Enter a note at the cursor, then move on. Normally it replaces what is there in that voice;
 * after a Delete in voice 1 (cursor.insert) it is inserted instead, like typing in a single line.
 */
function insertNote(note) {
  const which = state.target;
  const voice = activeVoice();
  const t = cursorTime(which);
  const insert = voice === 1 && !!state.cursor?.insert;
  const notes = notesOf(which, voice);
  commit(() => {
    let index;
    if (insert) {
      index = insertIndex(notes, t);
      notes.splice(index, 0, note);
    } else {
      index = placeNote(notes, t, note, voice === 2);
    }
    afterEnter(which, voice, index, insert);
    if (state.barView) state.barIndex = Math.floor(cursorTime(which) / barLength(state[which]) + EPS); // the one-bar view follows the cursor
  });
  beep(note.pitch);
}

const durationOf = () => ({ dur: state.dur, ...(state.dot && { dot: true }) });

function enterNote(letter, octave) {
  const acc = accidentalFor(state[state.target], letter);
  insertNote({ pitch: formatPitch({ letter, acc, octave }), ...durationOf() });
}

function buildKeyboard() {
  const rows = $('#kb-rows');
  keyLayout(3).forEach((row, r) => {
    const el = document.createElement('div');
    el.className = 'kb-row';
    el.dataset.row = r;
    el.innerHTML = row.map((k) => `<button class="key" data-key="${k.key}"><b></b><kbd>${k.key}</kbd></button>`).join('');
    rows.append(el);
  });
  rows.addEventListener('click', (e) => {
    const key = e.target.closest('[data-key]')?.dataset.key;
    const note = key && lookupKey(key, state.octave);
    if (note && note.octave <= 8) enterNote(note.letter, note.octave);
  });
  const shift = (d) => {
    state.octave = clamp(state.octave + d, MIN_BASE, MAX_BASE);
    persist();
    render();
  };
  $('#oct-down').addEventListener('click', () => shift(-1));
  $('#oct-up').addEventListener('click', () => shift(1));
}

function renderKeyboard() {
  const score = state[state.target];
  const sign = state.acc === 'n' ? '\u266E' : null;
  for (const row of keyLayout(state.octave)) {
    for (const k of row) {
      const el = $(`[data-key="${k.key}"]`, $('#kb-rows'));
      const acc = accidentalFor(score, k.letter);
      el.querySelector('b').textContent = `${k.letter}${sign && acc === 0 && (keyAlterations(score.key)[k.letter] ?? 0) !== 0 ? sign : ACC_SIGN[acc]}${k.octave}`;
      el.disabled = k.octave > 8;
    }
  }
  $('#oct-label').textContent = `${state.octave}\u2013${state.octave + 2}`;
  $('#oct-down').disabled = state.octave <= MIN_BASE;
  $('#oct-up').disabled = state.octave >= MAX_BASE;
}

function flashKey(key) {
  const el = $(`[data-key="${key}"]`, $('#kb-rows'));
  el?.classList.add('down');
  setTimeout(() => el?.classList.remove('down'), 140);
}

// ---------- playback ----------

function togglePlay(which) {
  const wasPlaying = state.playing?.which;
  state.playing?.stop();
  if (wasPlaying === which) return;
  const stop = playScore(state[which], {
    onNote: (voice, i) => {
      for (const el of cards[which].staff.querySelectorAll(`.playing[data-v="${voice}"]`)) el.classList.remove('playing');
      cards[which].staff.querySelector(`[data-v="${voice}"][data-i="${i}"]`)?.classList.add('playing');
    },
    onEnd: () => {
      for (const el of cards[which].staff.querySelectorAll('.playing')) el.classList.remove('playing');
      if (state.playing?.which === which) state.playing = null;
      renderCard(which);
    },
  });
  state.playing = { which, stop };
  renderCard(which);
}

// ---------- DOM: toolbar, note list, json, result ----------

function syncToolbar() {
  for (const b of document.querySelectorAll('[data-dur]')) b.classList.toggle('active', b.dataset.dur === state.dur);
  for (const b of document.querySelectorAll('[data-acc]')) b.setAttribute('aria-pressed', String(b.dataset.acc === state.acc));
  $('#tool-rest').setAttribute('aria-pressed', String(state.rest));
  $('#tool-dot').setAttribute('aria-pressed', String(state.dot));
  $('#tool-lock').setAttribute('aria-pressed', String(state.accLock));
  $('#piano-toggle').setAttribute('aria-pressed', String(state.piano));
  $('#erase').setAttribute('aria-pressed', String(state.erase));
  $('#tool-erase').classList.toggle('open', state.erase);
  for (const b of document.querySelectorAll('[data-erase]')) b.setAttribute('aria-pressed', String(state.erase && b.dataset.erase === state.eraseMode));
  $('#board-pin').setAttribute('aria-pressed', String(state.pinned));
  $('#board-pin').disabled = state.barView;
  $('#full-zoom-in').disabled = state.pinned || state.barView || state.zoom >= ZOOM_MAX;
  $('#full-zoom-out').disabled = state.pinned || state.barView || state.zoom <= ZOOM_MIN;
  $('#bar-mode').setAttribute('aria-pressed', String(state.barView));
  $('#pos-prev').disabled = cursorTime() <= EPS;
  $('#bars-wrap').setAttribute('aria-pressed', String(state.barsPerLine > 0));
  $('#bars-wrap').disabled = state.barView;
  $('#grid-size').value = state.grid;
  if (state.barView) {
    $('#bar-label').textContent = `${state.barIndex + 1}/${barCount()}`;
    $('#bar-badge').textContent = String(state.barIndex + 1);
    $('#bar-prev').disabled = state.barIndex <= 0;
    $('#bar-next').disabled = state.barIndex >= barCount() - 1;
  }
  $('#tool-voice').dataset.strict = String(strict());
  for (const b of document.querySelectorAll('[data-voice]')) b.setAttribute('aria-pressed', String(Number(b.dataset.voice) === activeVoice()));
  $('#tempo-value').textContent = String(state.mine.tempo);
  $('#tempo-play').innerHTML = state.playing?.which === 'mine' ? '&#9632; Stop' : '&#9654; Play my notes';
  $('#undo').disabled = history.length === 0;
  $('#redo').disabled = future.length === 0;
  $('#full-play').textContent = state.playing?.which === 'mine' ? '\u25A0' : '\u25B6';
}

const options = (list, current) => list.map(([v, label]) => `<option value="${v}"${String(v) === String(current) ? ' selected' : ''}>${label}</option>`).join('');

function noteRow(n, v, i, selected) {
  const p = parsePitch(n.pitch);
  const letter = p ? p.letter : REST;
  return `<li data-v="${v}" data-i="${i}" class="${selected ? 'sel' : ''}">
        <span class="idx">${i + 1}</span>
        <select data-f="letter">${options([...LETTERS, REST].map((l) => [l, l === REST ? 'rest' : l]), letter)}</select>
        <select data-f="acc"${p ? '' : ' disabled'}>${options([[0, '♮'], [1, '♯'], [-1, '♭']], p?.acc ?? 0)}</select>
        <input data-f="octave" type="number" min="0" max="8" value="${p?.octave ?? 4}"${p ? '' : ' disabled'}>
        <select data-f="dur">${options(Object.entries(DURATIONS).map(([k, d]) => [k, d.name]), n.dur)}</select>
        <label class="dotbox" title="Dotted"><input data-f="dot" type="checkbox"${n.dot ? ' checked' : ''}>.</label>
        <button data-f="del" title="Delete note">×</button>
      </li>`;
}

function renderNoteList() {
  const which = state.target;
  const score = state[which];
  $('#notes-target').textContent = `— ${LABELS[which]}`;
  const sel = state.selected;
  const showTwo = hasSecondVoice(score) || activeVoice() === 2;
  const parts = [];
  for (const v of showTwo ? [1, 2] : [1]) {
    const notes = voiceNotes(score, v);
    if (showTwo) parts.push(`<li class="voice-head v${v}">Voice ${v} <small>${v === 1 ? 'upper' : 'lower'}</small></li>`);
    parts.push(...notes.map((n, i) => noteRow(n, v, i, sel?.which === which && sel.voice === v && sel.index === i)));
    if (!notes.length) parts.push('<li class="muted">No notes yet — click on the staff or type on the keyboard.</li>');
  }
  $('#note-list').innerHTML = parts.join('');
}

function onNoteListChange(e) {
  const li = e.target.closest('li[data-i]');
  if (!li || !e.target.dataset.f) return;
  const index = Number(li.dataset.i);
  const voice = Number(li.dataset.v);
  const which = state.target;
  const field = (f) => li.querySelector(`[data-f=${f}]`).value;
  const note = notesOf(which, voice)[index];
  commit(() => {
    const letter = field('letter');
    note.pitch = letter === REST ? REST : formatPitch({ letter, acc: Number(field('acc')), octave: clamp(Number(field('octave')) || 4, 0, 8) });
    note.dur = field('dur');
    if (li.querySelector('[data-f=dot]').checked) note.dot = true;
    else delete note.dot;
    state.selected = { which, voice, index };
  });
  if (note.pitch !== REST) beep(note.pitch);
}

function renderJson() {
  const ta = $('#json');
  $('#json-target').textContent = `— ${LABELS[state.target]}`;
  if (document.activeElement !== ta) {
    ta.value = stringifyScore(state[state.target]);
    $('#json-errors').innerHTML = '';
  }
}

function applyJson() {
  const errors = $('#json-errors');
  let raw;
  try {
    raw = JSON.parse($('#json').value);
  } catch (err) {
    errors.innerHTML = `<li>Invalid JSON: ${err.message}</li>`;
    return;
  }
  const v = validateScore(raw);
  if (!v.ok) {
    errors.innerHTML = v.errors.map((m) => `<li>${m}</li>`).join('');
    return;
  }
  $('#json').blur();
  const which = state.target;
  commit(() => {
    state[which] = v.score;
    state.selected = null;
    state.cursor = null;
    state.voiceChoice = null;
  });
}

const TAG = { pitch: 'Wrong pitch', duration: 'Wrong length', both: 'Wrong note', missing: 'Missing', extra: 'Extra' };

function renderResult() {
  const el = $('#result');
  const r = state.result;
  if (!r) {
    el.innerHTML = '<h2>Check</h2><p class="muted">Press <b>✔ Check</b> to compare My notes with the Original. Wrong notes are highlighted on both staves.</p>';
    return;
  }
  const { stats } = r;
  const bad = r.items.filter((it) => it.status !== 'ok');
  const mineIssues = barIssues(state.mine).map((i) => i.message);
  el.innerHTML = `
    <div class="summary ${r.passed ? 'pass' : 'fail'}">
      <span class="big">${stats.ok} / ${stats.total}</span>
      <span>${r.passed ? 'Perfect! Every note matches.' : `notes correct (${stats.percent}%)`}</span>
      ${r.passed && LIBRARY[state.lib.piece].exercises[state.lib.ex + 1] ? '<button class="primary" id="next-exercise">Next exercise \u2192</button>' : ''}
    </div>
    ${bad.length ? `<p class="stats">${stats.wrongPitch + stats.wrongBoth} wrong pitch · ${stats.wrongDuration + stats.wrongBoth} wrong length · ${stats.missing} missing · ${stats.extra} extra</p>` : ''}
    ${r.meta.length ? `<ul class="lint">${r.meta.map((m) => `<li>${m}</li>`).join('')}</ul>` : ''}
    ${mineIssues.length ? `<ul class="lint">${mineIssues.map((m) => `<li>My notes: ${m}</li>`).join('')}</ul>` : ''}
    ${bad.length ? `<ul class="issues">${bad
      .map((it) => `<li data-mine="${it.mineIndex === null ? '' : `${it.voice}:${it.mineIndex}`}"><span class="tag ${it.status}">${TAG[it.status]}</span><span>Bar ${it.bar}, note ${it.pos}${it.several ? ` (voice ${it.voice})` : ''}: ${it.message}</span></li>`)
      .join('')}</ul>` : ''}`;
}

// ---------- render ----------

let pianoPlaced = false;
let barGeo = null; // size of the one-bar view: { W (layout width), s (scale) }
function render() {
  const bar = state.full && state.barView;
  document.documentElement.classList.toggle('barview', bar);
  document.documentElement.classList.toggle('piano', state.piano);
  $('#piano').hidden = !state.piano;
  if (!state.piano) pianoPlaced = false;
  else if (!pianoPlaced && $('#piano').clientWidth > 0) {
    placePiano(); // just appeared (opened, or the page was opened with it): show the keys where they were
    pianoPlaced = true;
  }
  if (bar) {
    state.barIndex = clamp(state.barIndex, 0, barCount() - 1);
    barGeo = barGeometry();
  }
  const sel = state.selected;
  if (sel && !notesOf(sel.which, sel.voice)[sel.index]) state.selected = null;
  for (const which of WHICH) renderCard(which);
  renderLibrary();
  renderTop();
  renderKeyboard();
  syncToolbar();
  renderNoteList();
  renderJson();
  renderResult();
}

// ---------- wiring ----------

function bindToolbar() {
  $('#tool-dur').addEventListener('click', (e) => {
    const dur = e.target.closest('[data-dur]')?.dataset.dur;
    if (dur) setDur(dur);
  });
  $('#tool-acc').addEventListener('click', (e) => {
    const acc = e.target.closest('[data-acc]')?.dataset.acc;
    if (acc) setAcc(acc);
  });
  $('#tool-lock').addEventListener('click', () => {
    state.accLock = !state.accLock;
    render();
  });
  $('#tool-dot').addEventListener('click', () => setDot(!state.dot));
  $('#tool-rest').addEventListener('click', () => {
    state.rest = !state.rest;
    render();
  });
  // eraser: one tap opens it (the choice of note / bar slides out), the next tap closes it
  $('#erase').addEventListener('click', () => {
    state.erase = !state.erase;
    render();
  });
  $('#tool-erase').addEventListener('click', (e) => {
    const mode = e.target.closest('[data-erase]')?.dataset.erase;
    if (!mode) return;
    state.erase = true;
    state.eraseMode = mode;
    render();
  });
  buildSoundModal();
  $('#piano-toggle').addEventListener('click', () => {
    state.piano = !state.piano;
    persist();
    render();
    applyBoard();
  });
  $('#bar-mode').addEventListener('click', () => {
    state.barView = !state.barView;
    if (state.barView) state.barIndex = Math.floor(cursorTime() / barLength(state[state.target]) + EPS);
    render();
    applyBoard();
  });
  $('#bars-wrap').addEventListener('click', () => {
    state.barsPerLine = state.barsPerLine ? 0 : MAX_BARS;
    persist();
    render();
    applyBoard();
  });
  $('#pos-prev').addEventListener('click', () => stepPosition(-1));
  $('#pos-next').addEventListener('click', () => stepPosition(1));
  $('#pos-end').addEventListener('click', positionAtEnd);
  $('#bar-prev').addEventListener('click', () => stepBar(-1));
  $('#bar-next').addEventListener('click', () => stepBar(1));
  $('#grid-size').innerHTML = GRIDS.map(([k, label]) => `<option value="${k}">${label}</option>`).join('');
  $('#grid-size').addEventListener('change', (e) => {
    state.grid = e.target.value;
    persist();
    render();
  });
  $('#board-pin').addEventListener('click', () => {
    state.pinned = !state.pinned;
    render();
  });
  $('#undo').addEventListener('click', undo);
  $('#redo').addEventListener('click', redo);
  $('#clear-mine').addEventListener('click', () => {
    commit(() => {
      const o = state.original;
      state.mine = emptyScore({ title: state.mine.title, clef: o.clef, key: o.key, time: o.time, tempo: o.tempo });
      state.selected = null;
      state.cursor = null;
      state.voiceChoice = null;
      state.target = 'mine';
    });
  });
  $('#check').addEventListener('click', () => {
    state.result = compare(state.original, state.mine);
    render();
    $('#result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  $('#tool-voice').addEventListener('click', (e) => {
    const v = Number(e.target.closest('[data-voice]')?.dataset.voice);
    if (!v) return;
    if (state.voiceChoice === v) {
      state.voiceChoice = null; // pressing the picked voice again goes back to automatic
      render();
    } else setVoice(v);
  });

  $('#add-note').addEventListener('click', () => {
    const score = state[state.target];
    const last = voiceNotes(score, activeVoice()).at(-1);
    const pitch = state.rest ? REST : last && last.pitch !== REST ? last.pitch : score.clef === 'bass' ? 'D3' : 'B4';
    insertNote({ pitch, ...durationOf() });
  });
  $('#note-list').addEventListener('change', onNoteListChange);
  $('#note-list').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    const index = Number(li.dataset.i);
    const voice = Number(li.dataset.v);
    if (e.target.dataset.f === 'del') {
      deleteSelectedOrAt(state.target, voice, index);
    } else if (!e.target.closest('select, input')) {
      select(state.target, voice, index);
    }
  });

  $('#result').addEventListener('click', (e) => {
    if (e.target.closest('#next-exercise')) return stepExercise(1);
    const [v, i] = (e.target.closest('li[data-mine]')?.dataset.mine ?? '').split(':');
    if (i !== undefined) select('mine', Number(v), Number(i));
  });

  $('#json-apply').addEventListener('click', applyJson);
  $('#json-copy').addEventListener('click', () => navigator.clipboard?.writeText($('#json').value));
  $('#json-download').addEventListener('click', () => {
    const score = state[state.target];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([stringifyScore(score)], { type: 'application/json' }));
    a.download = `${score.title.replace(/\W+/g, '-').toLowerCase() || 'score'}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#json-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $('#json').value = await file.text();
    e.target.value = '';
    applyJson();
  });
}

/** Duration, dot and accidental are modes for the notes you enter next; they never change existing notes. */
function setDur(dur) {
  state.dur = dur;
  render();
}

function setAcc(acc) {
  state.acc = state.acc === acc ? 'auto' : acc;
  render();
}

function setDot(dot) {
  state.dot = dot;
  render();
}

const ACC_KEYS = { Digit3: '#', Digit4: 'b', Digit5: 'n' }; // Shift+3 sharp, Shift+4 flat, Shift+5 natural

/**
 * Delete a note. In voice 2 it becomes a rest so the notes after it keep their time.
 * Voice 1 stays a single line: the selection moves on to the next note and typing inserts at the gap.
 */
function deleteSelectedOrAt(which, voice, index) {
  const notes = notesOf(which, voice);
  commit(() => {
    deleteNote(notes, index, voice === 2);
    if (index < notes.length) {
      state.selected = { which, voice, index };
      state.cursor = { voice, t: startOf(notes, index), ...(voice === 1 && { insert: true }) };
    } else {
      // deleted the last note: the cursor is at the end again
      state.selected = notes.length ? { which, voice, index: notes.length - 1 } : null;
      state.cursor = voice === 1 ? null : { voice: 2, t: endTime(notes) };
    }
  });
}

/** Leave the notes behind: the cursor goes to the end of the voice, ready to add more. */
function goToEnd(voice) {
  const which = state.target;
  state.selected = null;
  state.cursor = voice === 1 ? null : { voice: 2, t: endTime(state[which].voice2) };
  render();
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyZ' || e.key.toLowerCase() === 'z')) {
    e.preventDefault();
    return e.shiftKey ? redo() : undo();
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  const letterKey = keyFromCode(e.code);
  const played = letterKey && lookupKey(letterKey, state.octave);
  if (played && played.octave <= 8) {
    e.preventDefault();
    if (!e.repeat) {
      flashKey(letterKey);
      enterNote(played.letter, played.octave);
    }
    return;
  }
  if (e.code === 'Space' && !e.target.closest('button')) {
    e.preventDefault();
    if (!e.repeat) insertNote({ pitch: REST, ...durationOf() });
    return;
  }

  if (e.shiftKey && ACC_KEYS[e.code]) {
    e.preventDefault();
    return setAcc(ACC_KEYS[e.code]);
  }
  if (e.key === '.') return setDot(!state.dot);
  if (e.key in { 1: 1, 2: 1, 3: 1, 4: 1 }) return setDur(['w', 'h', 'q', 'e'][Number(e.key) - 1]);

  if (e.code === 'Tab' && !e.shiftKey) {
    e.preventDefault();
    return setVoice(activeVoice() === 1 ? 2 : 1);
  }

  const which = state.target;
  if (e.key === 'Escape' && strict()) {
    state.voiceChoice = null;
    return render();
  }
  if (strict() && ['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    if (e.key === 'Home') return setCursorTime(state.voiceChoice, 0);
    if (e.key === 'End') return goToEnd(state.voiceChoice);
    return moveBySlot(e.key === 'ArrowLeft' ? -1 : 1);
  }
  if (e.key === 'Home') {
    e.preventDefault();
    if (state[which].notes.length) select(which, 1, 0);
    return;
  }
  if (e.key === 'End') {
    e.preventDefault();
    return goToEnd(1);
  }

  const sel = state.selected;
  if (!sel) {
    // nothing selected: the cursor is at the end, so Left steps back onto the last note
    if (e.key === 'ArrowLeft' && state[which].notes.length) {
      e.preventDefault();
      select(which, 1, state[which].notes.length - 1);
    }
    return;
  }
  const notes = notesOf(sel.which, sel.voice);
  const note = notes[sel.index];
  if (!note) return;
  const score = state[sel.which];
  const dir = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;

  if (dir && note.pitch !== REST) {
    e.preventDefault();
    commit(() => (note.pitch = pitchFromDia(score, diatonic(parsePitch(note.pitch)) + dir * (e.shiftKey ? 7 : 1))));
    beep(note.pitch);
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    select(sel.which, sel.voice, Math.max(0, sel.index - 1));
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    if (sel.index < notes.length - 1) select(sel.which, sel.voice, sel.index + 1);
    else goToEnd(sel.voice);
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteSelectedOrAt(sel.which, sel.voice, sel.index);
  }
});

const isHorizontal = () => state.full || landscapeMQ.matches;

function setZoom(z) {
  if (state.full && (state.pinned || state.barView)) return;
  const old = state.zoom;
  state.zoom = Math.round(clamp(z, ZOOM_MIN, ZOOM_MAX) * 100) / 100;
  persist();
  if (state.full) {
    // scale about the middle of the visible board
    const c = boardCenter();
    board.x = c.x - ((c.x - board.x) * state.zoom) / old;
    board.y = c.y - ((c.y - board.y) * state.zoom) / old;
    applyBoard();
    return;
  }
  render();
}
const stepZoom = (dir) => setZoom(state.zoom * (dir > 0 ? 1.25 : 0.8));
$('#zoom-in').addEventListener('click', () => stepZoom(1));
$('#zoom-out').addEventListener('click', () => stepZoom(-1));
$('#zoom-reset').addEventListener('click', () => setZoom(1));

/** Scroll a sideways staff so the cursor / selected note is visible. */
function keepInView(staff) {
  const el = $('.note.selected', staff) ?? $('.cursor', staff);
  if (!el) return;
  const r = el.getBoundingClientRect();
  const box = staff.getBoundingClientRect();
  if (r.right > box.right - 20) staff.scrollLeft += r.right - box.right + 60;
  else if (r.left < box.left + 20) staff.scrollLeft -= box.left - r.left + 60;
}

// both staves scroll together so the original and my notes stay lined up
let syncing = false;
function syncScroll(from) {
  if (syncing) return;
  syncing = true;
  for (const which of WHICH) if (cards[which].staff !== from) cards[which].staff.scrollLeft = from.scrollLeft;
  syncing = false;
}

// Touch on a sideways staff: one finger pans (with a little momentum), two fingers pinch to scale and keep the
// point between them in place. The staff has touch-action: none, so the browser never takes the gesture over.
const touches = new Map();
let pinch = null;
let gestureEnd = 0; // a tap right after a drag / pinch must not place a note
const scroller = () => (state.full ? $('.layout') : document.scrollingElement);
const staffsOf = () => WHICH.map((w) => cards[w].staff);

function startPinch(staff) {
  const [a, b] = [...touches.values()];
  const box = staff.getBoundingClientRect();
  const cx = (a.x + b.x) / 2 - box.left;
  pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: state.zoom, z: state.zoom, cx, anchor: (staff.scrollLeft + cx) / state.zoom, raf: 0 };
}

function movePinch(staff) {
  const [a, b] = [...touches.values()];
  if (!pinch) startPinch(staff);
  const z = clamp((pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.dist, ZOOM_MIN, ZOOM_MAX);
  pinch.z = z;
  $('#zoom-reset').textContent = `${Math.round(z * 100)}%`;
  if (isHorizontal()) {
    // the layout does not depend on the scale here: just resize the drawings, no re-layout while the fingers move
    for (const w of WHICH) {
      const svg = $('svg', cards[w].staff);
      if (svg && layouts[w]) svg.style.width = `${Math.round(layouts[w].width * z)}px`;
    }
    for (const st of staffsOf()) st.scrollLeft = pinch.anchor * z - pinch.cx;
  } else if (!pinch.raf) {
    pinch.raf = requestAnimationFrame(() => {
      if (!pinch) return;
      pinch.raf = 0;
      state.zoom = Math.round(pinch.z * 100) / 100;
      render();
    });
  }
}

function endPinch() {
  cancelAnimationFrame(pinch.raf);
  const { z, anchor, cx } = pinch;
  pinch = null;
  state.zoom = Math.round(z * 100) / 100;
  persist();
  render();
  if (isHorizontal()) for (const st of staffsOf()) st.scrollLeft = anchor * state.zoom - cx;
}

function bindPinch(staff) {
  let drag = null;
  let coast = 0;
  staff.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || state.full) return;
    cancelAnimationFrame(coast);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag = touches.size === 1 ? { id: e.pointerId, moved: 0, vx: 0, t: e.timeStamp } : null;
  });
  staff.addEventListener('pointermove', (e) => {
    if (state.full) return;
    const t = touches.get(e.pointerId);
    if (!t) return;
    const dx = e.clientX - t.x;
    const dy = e.clientY - t.y;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      drag = null;
      movePinch(staff);
    } else if (drag?.id === e.pointerId && staff.classList.contains('h-scroll')) {
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved < 8) return; // still a tap
      const d = { x: dx, y: dy };
      staff.scrollLeft -= d.x;
      scroller().scrollTop -= d.y;
      const dt = Math.max(1, e.timeStamp - drag.t);
      drag.vx = 0.8 * drag.vx + 0.2 * (d.x / dt);
      drag.t = e.timeStamp;
    }
  });
  const up = (e) => {
    if (state.full || !touches.delete(e.pointerId)) return;
    if (pinch && touches.size < 2) {
      endPinch();
      gestureEnd = Date.now();
    }
    if (drag?.id === e.pointerId) {
      if (drag.moved >= 8) {
        gestureEnd = Date.now();
        let v = Math.abs(drag.vx) > 0.15 && e.timeStamp - drag.t < 80 ? drag.vx : 0; // px/ms, still moving at release
        const step = () => {
          if (Math.abs(v) < 0.02) return;
          staff.scrollLeft -= v * 16;
          v *= 0.95;
          coast = requestAnimationFrame(step);
        };
        step();
      }
      drag = null;
    }
  };
  staff.addEventListener('pointerup', up);
  staff.addEventListener('pointercancel', up);
  staff.addEventListener('scroll', () => syncScroll(staff), { passive: true });
}


// ---------- full screen: an endless board ----------
// The staves sit on one board (#cards) that is moved and scaled with a CSS transform: drag with one finger in any
// direction, pinch with two (the point between the fingers stays put), wheel / ctrl+wheel on a desktop.
const board = { x: 8, y: 20 };
const layoutEl = $('.layout');
const toolbarEl = $('.toolbar');
const boardView = () => {
  const w = toolbarEl.getBoundingClientRect().left || layoutEl.clientWidth; // the tool column is not part of the view
  return { w, h: layoutEl.clientHeight };
};
const boardCenter = () => {
  const v = boardView();
  return { x: v.w / 2, y: v.h / 2 };
};

/** Keep some of the board on screen, so it can be dragged far but never lost. */
function clampBoard() {
  const v = boardView();
  const cards$ = $('#cards');
  const w = cards$.offsetWidth * state.zoom;
  const h = cards$.offsetHeight * state.zoom;
  const keep = 80;
  board.x = clamp(board.x, keep - w, v.w - keep);
  board.y = clamp(board.y, keep - h, v.h - keep);
}

function applyBoard() {
  if (state.barView) {
    $('#cards').style.transform = ''; // the bar view has no pan and no zoom
    return;
  }
  clampBoard();
  $('#cards').style.transform = `translate(${board.x.toFixed(1)}px, ${board.y.toFixed(1)}px) scale(${state.zoom})`;
  $('#zoom-reset').textContent = `${Math.round(state.zoom * 100)}%`;
}

/** Scale to z keeping the board point under (cx, cy) in place. */
function zoomAt(z, cx, cy) {
  z = clamp(z, ZOOM_MIN, ZOOM_MAX);
  board.x = cx - ((cx - board.x) * z) / state.zoom;
  board.y = cy - ((cy - board.y) * z) / state.zoom;
  state.zoom = z;
  applyBoard();
}

/** Scroll the board so the cursor / selected note is visible. */
function keepInBoard(staff) {
  if (state.pinned || state.barView) return;
  const el = $('.note.selected', staff) ?? $('.cursor', staff);
  if (!el) return;
  const r = el.getBoundingClientRect();
  const v = boardView();
  const mx = 40; // sideways: scroll a little before the cursor reaches the tools
  const my = 6; // up / down: only when it would leave the screen
  let moved = false;
  if (r.right > v.w - mx) (board.x -= r.right - v.w + 2 * mx), (moved = true);
  else if (r.left < mx) (board.x += mx - r.left + mx), (moved = true);
  if (r.bottom > v.h - my) (board.y -= r.bottom - v.h + 3 * my), (moved = true);
  else if (r.top < my) (board.y += my - r.top + 3 * my), (moved = true);
  if (moved) applyBoard();
}

function bindBoard() {
  const pts = new Map();
  let drag = null;
  let pinchStart = null;
  let coast = 0;
  let swipe = null; // one-bar view: a sideways swipe turns the page
  const mid = () => {
    const [a, b] = [...pts.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  layoutEl.addEventListener('pointerdown', (e) => {
    if (!state.full || e.pointerType !== 'touch' || e.target.closest('.toolbar')) return;
    if (state.barView) {
      swipe = { id: e.pointerId, x: e.clientX, y: e.clientY };
      return;
    }
    if (state.pinned) return;
    cancelAnimationFrame(coast);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag = pts.size === 1 ? { id: e.pointerId, moved: 0, vx: 0, vy: 0, t: e.timeStamp } : null;
    pinchStart = pts.size === 2 ? { ...mid(), z: state.zoom } : null;
  });
  layoutEl.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!state.full || state.pinned || !p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (pts.size === 2) {
      const before = mid();
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const now = mid();
      board.x += now.x - before.x; // two fingers also drag the board
      board.y += now.y - before.y;
      if (pinchStart?.d) zoomAt(pinchStart.z * (now.d / pinchStart.d), now.x, now.y);
      else applyBoard();
      gestureEnd = Date.now();
      drag = null;
      return;
    }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (drag?.id !== e.pointerId) return;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.moved < 8) return; // still a tap
    board.x += dx;
    board.y += dy;
    applyBoard();
    const dt = Math.max(1, e.timeStamp - drag.t);
    drag.vx = 0.8 * drag.vx + 0.2 * (dx / dt);
    drag.vy = 0.8 * drag.vy + 0.2 * (dy / dt);
    drag.t = e.timeStamp;
  });
  const up = (e) => {
    if (swipe && e.pointerId === swipe.id) {
      const dx = e.clientX - swipe.x;
      const dy = e.clientY - swipe.y;
      swipe = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) {
        gestureEnd = Date.now(); // not a tap
        stepBar(dx < 0 ? 1 : -1);
      }
      return;
    }
    if (!pts.delete(e.pointerId)) return;
    if (pinchStart) {
      pinchStart = null;
      gestureEnd = Date.now();
      persist();
      // the finger left over carries on as a pan, not as a tap
      const rest = [...pts.entries()][0];
      drag = rest ? { id: rest[0], moved: 99, vx: 0, vy: 0, t: e.timeStamp } : null;
      return;
    }
    if (drag?.id === e.pointerId) {
      if (drag.moved >= 8) {
        gestureEnd = Date.now();
        let { vx, vy } = e.timeStamp - drag.t < 80 ? drag : { vx: 0, vy: 0 }; // px/ms, still moving at release
        const step = () => {
          if (Math.hypot(vx, vy) < 0.02) return;
          board.x += vx * 16;
          board.y += vy * 16;
          vx *= 0.95;
          vy *= 0.95;
          applyBoard();
          coast = requestAnimationFrame(step);
        };
        step();
      }
      drag = null;
    }
  };
  layoutEl.addEventListener('pointerup', up);
  layoutEl.addEventListener('pointercancel', up);
  layoutEl.addEventListener(
    'wheel',
    (e) => {
      if (!state.full) return;
      e.preventDefault();
      if (state.pinned || state.barView) return;
      if (e.ctrlKey) zoomAt(state.zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
      else {
        board.x -= e.deltaX;
        board.y -= e.deltaY;
        applyBoard();
      }
    },
    { passive: false }
  );
}
bindBoard();


// ---------- drag a note up or down ----------
// Press a note and move up / down: it follows in steps of the staff (the key signature decides the accidental).
// On a touch screen a note must be selected first, so that a drag on any other note still pans the board.
function bindNoteDrag() {
  let d = null;
  const pitchAt = (score, dia) => {
    const n = clamp(dia, 0, 8 * 7 + 6);
    return formatPitch(fromDiatonic(n, keyAlterations(score.key)[LETTERS[n % 7]] ?? 0));
  };
  $('#cards').addEventListener(
    'pointerdown',
    (e) => {
      if (state.erase || e.button > 0 || (e.pointerType !== 'mouse' && !state.full)) return;
      const noteEl = e.target.closest('.note');
      const card = e.target.closest('.score-card');
      if (!noteEl || !card || card.dataset.which !== state.target || noteEl.classList.contains('dim')) return;
      const which = state.target;
      const v = Number(noteEl.dataset.v);
      const i = Number(noteEl.dataset.i);
      const note = notesOf(which, v)[i];
      if (!note || note.pitch === REST) return;
      const sel = state.selected;
      if (e.pointerType === 'touch' && !(sel && sel.which === which && sel.voice === v && sel.index === i)) return;
      e.stopPropagation(); // not a pan of the board
      d = { id: e.pointerId, which, v, i, cy: e.clientY, dia: diatonic(parsePitch(note.pitch)), moved: false, pushed: false };
    },
    true
  );
  window.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    const svg = $('svg', cards[d.which].staff);
    const y = svgPoint(svg, e).y;
    if (!d.moved) {
      if (Math.abs(e.clientY - d.cy) < 6) return; // still a tap
      d.moved = true;
      d.y0 = y;
    }
    const note = notesOf(d.which, d.v)[d.i];
    if (!note) return;
    const pitch = pitchAt(state[d.which], d.dia + Math.round((d.y0 - y) / STEP));
    if (pitch === note.pitch) return;
    if (!d.pushed) {
      history.push(snapshot()); // one undo step for the whole drag
      if (history.length > 100) history.shift();
      future.length = 0;
      d.pushed = true;
    }
    note.pitch = pitch;
    state.result = null;
    state.target = d.which;
    state.selected = { which: d.which, voice: d.v, index: d.i };
    beep(pitch);
    render();
  });
  const end = (e) => {
    if (!d || e.pointerId !== d.id) return;
    if (d.moved) {
      gestureEnd = Date.now();
      persist();
    }
    d = null;
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}
bindNoteDrag();



// ---------- speed ----------
// One speed for both staves: the tempo written in the scores. The slider changes it as it moves; nudge buttons give
// fine steps; the favourites keep the speeds worth coming back to.

const speed = () => state.mine.tempo;

/** Show the speed everywhere without redrawing the staves (cheap enough to run on every slider movement). */
function showSpeed() {
  const v = speed();
  $('#tempo-value').textContent = String(v);
  $('#tempo-num').textContent = String(v);
  $('#tempo-name').textContent = tempoName(v);
  $('#tempo-slider').value = String(v);
  for (const el of document.querySelectorAll('[data-meta=tempo]')) el.value = String(v);
  const fav = hasFav(state.tempoFavs, v);
  const save = $('#tempo-save');
  save.setAttribute('aria-pressed', String(fav));
  save.innerHTML = fav ? '&#9829; In favorites (tap to remove)' : '&#9825; Save to favorites';
  $('#tempo-favs').innerHTML = state.tempoFavs.length
    ? state.tempoFavs
        .map((b) => `<span class="fav${b === v ? ' current' : ''}"><button class="fav-set" data-fav="${b}" title="${tempoName(b)}">${b}</button><button class="fav-del" data-fav-del="${b}" aria-label="Remove ${b} from favorites">&times;</button></span>`)
        .join('')
    : '<span class="muted">Nothing saved yet: set a speed, then tap "Save to favorites".</span>';
}

function setSpeed(bpm, final = true) {
  const v = clampTempo(bpm);
  if (v !== speed() || final) {
    state.mine.tempo = v;
    state.original.tempo = v;
  }
  showSpeed();
  if (final) {
    persist();
    render(); // the staves and the tempo fields follow
  }
}

function openTempoModal() {
  $('#tempo-slider').min = String(TEMPO_MIN);
  $('#tempo-slider').max = String(TEMPO_MAX);
  showSpeed();
  $('#tempo-modal').hidden = false;
  document.body.classList.add('modal-open');
}

function closeTempoModal() {
  $('#tempo-modal').hidden = true;
  document.body.classList.remove('modal-open');
}

function bindTempoModal() {
  $('#tempo-open').addEventListener('click', openTempoModal);
  $('#tempo-close').addEventListener('click', closeTempoModal);
  const modal = $('#tempo-modal');
  modal.addEventListener('click', (e) => {
    if (e.target === modal) return closeTempoModal(); // the backdrop
    const nudge = e.target.closest('[data-nudge]')?.dataset.nudge;
    const fav = e.target.closest('[data-fav]')?.dataset.fav;
    const del = e.target.closest('[data-fav-del]')?.dataset.favDel;
    if (nudge) setSpeed(speed() + Number(nudge));
    else if (fav) setSpeed(Number(fav));
    else if (del) {
      state.tempoFavs = removeFav(state.tempoFavs, Number(del));
      persist();
      showSpeed();
    } else if (e.target.closest('#tempo-save')) {
      state.tempoFavs = hasFav(state.tempoFavs, speed()) ? removeFav(state.tempoFavs, speed()) : addFav(state.tempoFavs, speed());
      persist();
      showSpeed();
    } else if (e.target.closest('#tempo-play')) togglePlay('mine');
  });
  $('#tempo-slider').addEventListener('input', (e) => setSpeed(Number(e.target.value), false)); // live, no redraw
  $('#tempo-slider').addEventListener('change', (e) => setSpeed(Number(e.target.value))); // let go: save and redraw
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) closeTempoModal();
  });
}

// ---------- tool panel layout ----------
// In full screen the tools of the right-hand panel follow state.panel: a list of tool ids and null (an empty cell).
// Each tool gets that position as its CSS `order`, a null becomes a gap cell, a tool that is not listed is hidden.
// The settings button opens an editor: drag a tool (press and hold on a touch screen) to another cell, drop it on a
// tool to swap, on an empty cell to leave a gap, on "hidden tools" to hide it. A tap picks a tool up: it can then be
// coloured, or moved into an empty cell (or hidden) with another tap.

const PANEL_TOOLS = {
  'dur-w': '[data-dur="w"]', 'dur-h': '[data-dur="h"]', 'dur-q': '[data-dur="q"]', 'dur-e': '[data-dur="e"]', dot: '#tool-dot',
  'acc-#': '[data-acc="#"]', 'acc-b': '[data-acc="b"]', 'acc-n': '[data-acc="n"]',
  'voice-1': '[data-voice="1"]', 'voice-2': '[data-voice="2"]', rest: '#tool-rest',
  piano: '#piano-toggle', sound: '#sound-open',
  erase: '#erase', 'erase-note': '[data-erase="note"]', 'erase-bar': '[data-erase="bar"]',
  undo: '#undo', redo: '#redo', check: '#check',
  play: '#full-play', 'zoom-out': '#full-zoom-out', 'zoom-in': '#full-zoom-in', 'bar-mode': '#bar-mode', wrap: '#bars-wrap', pin: '#board-pin',
  settings: '#panel-settings', exit: '#full-exit', tempo: '#tempo-open',
  'pos-prev': '#pos-prev', 'pos-next': '#pos-next', 'pos-end': '#pos-end',
  'bar-prev': '#bar-prev', 'bar-label': '#bar-label', 'bar-next': '#bar-next', 'grid-size': '#grid-size',
};
const PANEL_NAMES = {
  'dur-w': 'Whole note', 'dur-h': 'Half note', 'dur-q': 'Quarter note', 'dur-e': 'Eighth note', dot: 'Dotted',
  'acc-#': 'Sharp', 'acc-b': 'Flat', 'acc-n': 'Natural', 'voice-1': 'Voice 1', 'voice-2': 'Voice 2', rest: 'Rest',
  piano: 'Piano keys', sound: 'Sound', erase: 'Eraser', 'erase-note': 'Erase a note', 'erase-bar': 'Erase a bar',
  undo: 'Undo', redo: 'Redo', check: 'Check', play: 'Play', 'zoom-out': 'Smaller notes', 'zoom-in': 'Larger notes',
  'bar-mode': 'One-bar view', wrap: 'Bars per line', pin: 'Fix position and zoom', settings: 'Panel layout (stays)', exit: 'Leave full screen (stays)',
  'bar-prev': 'Previous bar', 'bar-label': 'Bar number', 'bar-next': 'Next bar', 'grid-size': 'Split size', tempo: 'Speed (BPM)',
  'pos-prev': 'Insert position back', 'pos-next': 'Insert position forward', 'pos-end': 'Insert position at the end',
};
const PANEL_IDS = Object.keys(PANEL_TOOLS);
// these show only when they apply (the one-bar view, the eraser being on); their cell stays empty meanwhile
const PANEL_CONDITIONAL = { 'bar-prev': 'one-bar view', 'bar-label': 'one-bar view', 'bar-next': 'one-bar view', 'grid-size': 'one-bar view', 'erase-note': 'eraser on', 'erase-bar': 'eraser on' };
const panelCols = () => (matchMedia('(orientation: landscape)').matches ? 3 : 2); // as the CSS of the panel
const toolEl = (id) => $(PANEL_TOOLS[id]);
let panelPicked = null; // a tool picked up by a tap, waiting for a cell

function applyPanel() {
  for (const id of PANEL_IDS) {
    const el = toolEl(id);
    if (!el) continue;
    const color = state.panelColors[id];
    if (color) {
      el.dataset.tc = '1';
      el.style.setProperty('--tc', color);
    } else {
      delete el.dataset.tc;
      el.style.removeProperty('--tc');
    }
  }
  for (const g of toolbarEl.querySelectorAll('.tool-gap')) g.remove();
  for (const id of PANEL_IDS) {
    const el = toolEl(id);
    if (!el) continue;
    el.style.order = '';
    el.classList.remove('tool-off');
  }
  if (!state.full) return; // the normal toolbar keeps its own layout
  state.panel.forEach((id, i) => {
    if (id === null) {
      const gap = document.createElement('div');
      gap.className = 'tool-gap';
      gap.style.order = i;
      toolbarEl.append(gap);
    } else if (toolEl(id)) toolEl(id).style.order = i;
  });
  for (const id of hiddenTools(state.panel, PANEL_IDS)) toolEl(id)?.classList.add('tool-off');
}

function panelChip(id) {
  const icon = id === 'tempo' ? `<span class="tempo-ico">&#9833;</span><span class="tv">${state.mine.tempo}</span>` : id === 'sound' ? '&#9834;' : id === 'grid-size' ? GRIDS.find(([k]) => k === state.grid)?.[1] : id === 'bar-label' ? 'n/N' : (toolEl(id)?.innerHTML ?? id);
  const fixed = REQUIRED.includes(id) ? ' fixed' : '';
  const cond = PANEL_CONDITIONAL[id] ? ' cond' : '';
  const name = PANEL_NAMES[id] + (PANEL_CONDITIONAL[id] ? ` (only in the ${PANEL_CONDITIONAL[id]})`.replace('in the eraser on', 'while the eraser is on') : '');
  const color = state.panelColors[id];
  const tint = color ? ` data-tc="1" style="--tc: ${color}"` : '';
  return `<div class="pchip${panelPicked === id ? ' picked' : ''}${fixed}${cond}" data-tool="${id}"${tint} role="button" aria-label="${name}" title="${name}">${icon}</div>`;
}

const PANEL_HINT = 'Press and hold a tool and drag it: onto a tool to swap, onto an empty cell to leave a gap, onto the hidden tools to hide it. Or tap a tool to colour it or to move it into an empty cell.';

function renderPanelEditor(hint = PANEL_HINT) {
  const cols = panelCols();
  const order = state.panel;
  const rows = Math.max(4, Math.ceil(order.length / cols) + 1);
  let cells = '';
  for (let i = 0; i < rows * cols; i++) {
    const id = order[i] ?? null;
    cells += `<div class="pcell${id ? '' : ' empty'}" data-cell="${i}">${id ? panelChip(id) : ''}</div>`;
  }
  $('#panel-grid').style.setProperty('--cols', cols);
  $('#panel-grid').innerHTML = cells;
  const hidden = hiddenTools(order, PANEL_IDS);
  $('#panel-tray').innerHTML = hidden.length ? hidden.map(panelChip).join('') : '<span class="muted">Every tool is on the panel.</span>';
  const bar = $('#panel-colors');
  bar.hidden = !panelPicked;
  if (panelPicked) {
    const now = state.panelColors[panelPicked] ?? null;
    $('.pc-label', bar).textContent = `Icon colour: ${PANEL_NAMES[panelPicked].replace(' (stays)', '')}`;
    $('#panel-swatches').innerHTML =
      `<button class="swatch none${now ? '' : ' current'}" data-color="" title="Default colour" aria-label="Default colour"></button>` +
      PALETTE.map(([name, hex]) => `<button class="swatch${now === hex ? ' current' : ''}" data-color="${hex}" style="background: ${hex}" title="${name}" aria-label="${name}"></button>`).join('');
  }
  $('#panel-hint').textContent = panelPicked ? `${PANEL_NAMES[panelPicked]}: tap an empty cell to move it there (or the hidden tools to hide it), or choose its icon colour above.` : hint;
}

function commitPanel(order) {
  state.panel = normalizeOrder(order);
  panelPicked = null;
  persist();
  applyPanel();
  renderPanelEditor();
}

function openPanelModal() {
  panelPicked = null;
  renderPanelEditor();
  $('#panel-modal').hidden = false;
  document.body.classList.add('modal-open');
}

function closePanelModal() {
  $('#panel-modal').hidden = true;
  document.body.classList.remove('modal-open');
  panelPicked = null;
}

function bindPanelEditor() {
  $('#panel-settings').addEventListener('click', openPanelModal);
  $('#panel-close').addEventListener('click', closePanelModal);
  $('#panel-reset').addEventListener('click', () => commitPanel([...DEFAULT_ORDER]));
  $('#panel-tidy').addEventListener('click', () => commitPanel(removeGaps(state.panel)));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#panel-modal').hidden) closePanelModal();
  });
  const modal = $('#panel-modal');
  const body = $('#panel-body');

  // where a tool would land: a cell of the panel, or the hidden tools
  const targetAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    const cell = el?.closest('#panel-grid .pcell');
    if (cell) return { cell: Number(cell.dataset.cell), el: cell };
    const tray = el?.closest('#panel-tray');
    return tray ? { tray: true, el: tray } : null;
  };
  const moveTool = (id, target) => {
    if (target.tray) {
      if (REQUIRED.includes(id)) {
        panelPicked = null;
        return renderPanelEditor(`${PANEL_NAMES[id].replace(' (stays)', '')} has to stay on the panel: it is the way back.`);
      }
      return commitPanel(removeTool(state.panel, id));
    }
    commitPanel(placeTool(state.panel, id, target.cell));
  };

  // drag: press and hold (a touch) or move (a mouse), then follow the finger
  let drag = null;
  const startDrag = () => {
    if (!drag) return;
    drag.active = true;
    drag.chip.classList.add('dragging');
    drag.ghost = drag.chip.cloneNode(true);
    drag.ghost.className = 'pchip pghost';
    document.body.append(drag.ghost);
    drag.ghost.style.left = `${drag.x}px`;
    drag.ghost.style.top = `${drag.y}px`;
    drag.px = drag.x;
    drag.py = drag.y;
    drag.raf = requestAnimationFrame(autoScroll);
    navigator.vibrate?.(8);
  };
  const highlight = () => {
    for (const o of modal.querySelectorAll('.over')) o.classList.remove('over');
    if (drag?.active) targetAt(drag.px, drag.py)?.el.classList.add('over');
  };
  // near the top or bottom edge of the list it scrolls by itself, so a tool can be taken to a cell that is out of sight
  const autoScroll = () => {
    if (!drag?.active) return;
    const box = body.getBoundingClientRect();
    const zone = 56;
    const v = drag.py < box.top + zone ? -(1 - (drag.py - box.top) / zone) : drag.py > box.bottom - zone ? 1 - (box.bottom - drag.py) / zone : 0;
    if (v) {
      body.scrollTop += Math.sign(v) * Math.max(1, Math.round(v * v * 9)); // gentle at the start of the edge zone, faster right at the edge; up or down
      highlight();
    }
    drag.raf = requestAnimationFrame(autoScroll);
  };
  const endDrag = () => {
    if (!drag) return;
    cancelAnimationFrame(drag.raf);
    clearTimeout(drag.timer);
    drag.ghost?.remove();
    drag.chip.classList.remove('dragging');
    for (const o of modal.querySelectorAll('.over')) o.classList.remove('over');
    drag = null;
  };
  body.addEventListener('pointerdown', (e) => {
    const chip = e.target.closest('.pchip');
    if (!chip || drag) return;
    drag = { id: chip.dataset.tool, chip, x: e.clientX, y: e.clientY, pid: e.pointerId, active: false, touch: e.pointerType !== 'mouse', ghost: null, timer: 0 };
    if (drag.touch) drag.timer = setTimeout(startDrag, 230);
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    if (!drag.active) {
      const far = Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
      if (drag.touch && far > 10) endDrag(); // it is a scroll, not a drag
      else if (!drag.touch && far > 5) startDrag();
      return;
    }
    drag.ghost.style.left = `${e.clientX}px`;
    drag.ghost.style.top = `${e.clientY}px`;
    drag.px = e.clientX;
    drag.py = e.clientY;
    highlight();
  });
  window.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    const d = drag;
    const target = d.active ? targetAt(e.clientX, e.clientY) : null;
    endDrag();
    if (d.active) {
      if (target) moveTool(d.id, target);
      return;
    }
    // a tap picks the tool up (it can then be coloured, or put in an empty cell); tapping it again puts it down
    panelPicked = panelPicked === d.id ? null : d.id;
    renderPanelEditor();
  });
  window.addEventListener('pointercancel', () => endDrag());
  // a drag must not scroll the list (this only works before the scroll has started, hence the press and hold)
  body.addEventListener('touchmove', (e) => drag?.active && e.preventDefault(), { passive: false });
  body.addEventListener('contextmenu', (e) => e.target.closest('.pchip') && e.preventDefault());
  // taps on an empty cell or on the hidden tools, with a tool picked up
  body.addEventListener('click', (e) => {
    const swatch = e.target.closest('.swatch');
    if (swatch && panelPicked) {
      state.panelColors = withColor(state.panelColors, panelPicked, swatch.dataset.color || null);
      persist();
      applyPanel();
      renderPanelEditor();
      return;
    }
    if (!panelPicked || e.target.closest('.pchip')) return;
    const cell = e.target.closest('#panel-grid .pcell');
    if (cell) moveTool(panelPicked, { cell: Number(cell.dataset.cell) });
    else if (e.target.closest('#panel-tray')) moveTool(panelPicked, { tray: true });
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closePanelModal(); // the backdrop
  });
}

/** Full screen: only the staves (an endless canvas to drag and scale) and the tools in a column on the right. */
function setFull(on) {
  state.full = on;
  document.documentElement.classList.toggle('full', on);
  // the tool column is fixed to the window: it cannot live inside the transformed board
  if (on) document.body.append(toolbarEl);
  else $('header', cards.mine.root).after(toolbarEl);
  $('#cards').style.transform = '';
  if (on) Object.assign(board, { x: 8, y: 20 });
  applyPanel();
  if (on) document.documentElement.requestFullscreen?.().catch(() => {});
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  render();
  if (on) applyBoard();
}
$('#fullscreen').addEventListener('click', () => setFull(true));
$('#full-exit').addEventListener('click', () => setFull(false));
$('#full-play').addEventListener('click', () => togglePlay('mine'));
$('#full-zoom-in').addEventListener('click', () => stepZoom(1));
$('#full-zoom-out').addEventListener('click', () => stepZoom(-1));
landscapeMQ.addEventListener('change', render);

// re-lay the staff out when the window (or phone orientation) changes its width
let lastWidth = 0;
new ResizeObserver(() => {
  const w = cards.mine.staff.clientWidth;
  if (w && Math.abs(w - lastWidth) > 2) {
    lastWidth = w;
    render();
  }
}).observe($('#cards'));

buildCards();
bindPanelEditor();
bindTempoModal();
setSound(state.sound);
setTimeout(warmUp, 600);
buildLibrary();
buildKeyboard();
bindToolbar();
render();

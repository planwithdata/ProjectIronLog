/**
 * workout-tools.js — The 2.0 additions to the logging card.
 *
 *   swap sheet      any movement in any slot: the program's declared stand-ins,
 *                   your custom exercises, other program exercises for the same
 *                   muscles, or a brand-new custom one created on the spot
 *                   ("Smith machine lunge" instead of dumbbell walking lunges)
 *   notes           a per-session note on each exercise (with quick chips), a
 *                   pinned setup note that shows every time ("seat 4, pin 7"),
 *                   and last session's note surfaced on today's card
 *   session bar     sticky elapsed clock, progress and Finish
 *   feel sheet      a 1–5 rating and a free-text note when finishing
 *   next up         tells the audio coach what follows the current rest
 *
 * Kept apart from pages/workout.js so that file stays the logging engine's UI
 * and these stay the conversational extras around it.
 */

import { el, icon, replace } from '../js/core/dom.js';
import { toast } from '../js/core/events.js';
import { relativeDay, formatClock } from '../js/core/format.js';
import * as programService from '../js/services/program-service.js';
import * as sessionService from '../js/services/session-service.js';
import * as exerciseNotes from '../js/services/exercise-notes-service.js';
import * as audioCoach from '../js/services/audio-coach.js';
import { openSheet } from './sheet.js';

/* --- Swap ---------------------------------------------------------------- */

/**
 * What are you actually doing in this slot?
 * Resolves after the swap is saved (and the unlogged rows re-seeded for the
 * performed movement), or with false when dismissed.
 */
export async function openSwapSheet(sessionId, exercise, entry) {
  const { declared, custom, program } = programService.getSwapOptions(exercise);
  const current = entry.substitution?.performedId ?? null;

  let equipment = 'smith-machine';
  const nameInput = el('input.input', {
    type: 'text',
    placeholder: `e.g. Smith machine ${exercise.name.toLowerCase().replace(/^(dumbbell|db|barbell|cable|machine)\s+/, '')}`,
    autocomplete: 'off',
    maxLength: 60,
    'aria-label': 'New exercise name',
  });
  const noteInput = el('input.input', {
    type: 'text',
    placeholder: 'Why? (optional) — e.g. dumbbells taken',
    maxLength: 140,
    'aria-label': 'Reason for the swap',
  });
  const equipChips = programService.CUSTOM_EQUIPMENT.map((option) => el('button.chip', {
    type: 'button',
    'aria-pressed': option.id === equipment ? 'true' : 'false',
    text: option.label,
    on: {
      click: (event) => {
        equipment = option.id;
        for (const chip of equipChips) chip.setAttribute('aria-pressed', chip === event.currentTarget ? 'true' : 'false');
      },
    },
  }));

  const row = (choice, finish) => el('button.choice-list__row', {
    type: 'button',
    'aria-current': choice.selected ? 'true' : null,
    on: { click: () => finish(choice.value) },
  }, [
    el('span.choice-list__icon', {}, [icon(choice.iconName ?? 'swap', { size: 17 })]),
    el('span.choice-list__body', {}, [
      el('span.choice-list__label', { text: choice.label }),
      choice.sub ? el('span.choice-list__sub', { text: choice.sub }) : null,
    ]),
    choice.selected ? icon('check', { size: 16, className: 'choice-list__tick' }) : null,
  ].filter(Boolean));

  const group = (title, choices, finish) => (choices.length
    ? el('div.swap-group', {}, [
        el('p.t-overline', { text: title }),
        el('div.choice-list', { style: { marginTop: 'var(--s-2)' } }, choices.map((choice) => row(choice, finish))),
      ])
    : null);

  const toChoice = (option) => ({
    value: { kind: 'use', id: option.id },
    label: option.label,
    sub: option.note ?? (option.comparableLoad ? 'Loads are comparable' : 'Keeps its own load history'),
    selected: option.id === current,
    iconName: option.kind === 'custom' ? 'edit' : 'swap',
  });

  const picked = await openSheet({
    title: 'What are you actually doing?',
    text: 'A swap counts as this exercise done, not skipped. Its loads keep their own history, so the planned exercise\'s targets are untouched.',
    body: (finish) => [
      group('Planned', [{ value: { kind: 'clear' }, label: exercise.name, sub: 'As programmed', selected: !current, iconName: 'check' }], finish),
      group('Program alternatives', declared.map(toChoice), finish),
      group('Your exercises', custom.map(toChoice), finish),
      group('Same muscles, elsewhere in your program', program.slice(0, 6).map(toChoice), finish),
      el('div.swap-group', {}, [
        el('p.t-overline', { text: 'Something else' }),
        el('div.swap-form', { style: { marginTop: 'var(--s-2)' } }, [
          nameInput,
          el('div.swap-equip', {}, equipChips),
          noteInput,
          el('button.btn.btn--tinted.btn--block', {
            type: 'button',
            on: {
              click: () => {
                if (!nameInput.value.trim()) { nameInput.focus(); toast('Give it a name first'); return; }
                finish({ kind: 'create' });
              },
            },
          }, [icon('plus', { className: 'btn__icon' }), el('span', { text: 'Create and use' })]),
          el('p.t-caption.t-faint', { text: 'Saved to your exercises and included in backups. It inherits this slot\'s sets, reps and rest.' }),
        ]),
      ]),
    ],
    actions: [{ label: 'Cancel', value: null, tone: 'plain' }],
  });

  if (!picked) return false;

  try {
    if (picked.kind === 'clear') {
      await sessionService.clearSubstitution(sessionId, exercise.id);
      await sessionService.reseedForPerformed(sessionId, exercise.id);
      toast(`Back to ${exercise.name}`);
      return true;
    }
    let id = picked.id;
    if (picked.kind === 'create') {
      const created = await programService.createCustomExercise({
        name: nameInput.value,
        equipment,
        substituteFor: exercise.id,
        note: noteInput.value,
      });
      id = created.id;
    }
    await sessionService.substituteEntry(sessionId, exercise.id, id);
    await sessionService.reseedForPerformed(sessionId, exercise.id);
    const reason = noteInput.value.trim();
    if (reason) {
      const existing = sessionService.getSessionById(sessionId)?.entries.find((e) => e.exerciseId === exercise.id)?.notes ?? '';
      await sessionService.setEntryNote(sessionId, exercise.id, existing ? `${existing}\n${reason}` : reason);
    }
    const label = programService.getExercise(id)?.name ?? 'the swap';
    toast(`Logging ${label} in this slot`, 'success');
    return true;
  } catch (error) {
    toast(error.message || 'Could not save that swap', 'danger');
    return false;
  }
}

/* --- Notes --------------------------------------------------------------- */

export const QUICK_NOTES = [
  'Machine taken', 'Swapped equipment', 'Felt strong', 'Low energy',
  'Form focus', 'Pain / niggle', 'Grip limited', 'Too heavy', 'Too light',
  'Rushed', 'Poor sleep', 'New PR feel',
];

/** Per-session note for one exercise. Resolves true when saved. */
export async function openEntryNoteSheet(sessionId, exercise, entry) {
  const area = el('textarea.input', {
    rows: 4,
    maxLength: 600,
    placeholder: 'What should next-week you know? e.g. "Smith lunges, 10/leg, felt easy — go +5"',
    'aria-label': `Note for ${exercise.name}`,
  });
  area.value = entry.notes ?? '';

  const chips = QUICK_NOTES.map((text) => el('button.chip', {
    type: 'button',
    'aria-pressed': area.value.includes(text) ? 'true' : 'false',
    text,
    on: {
      click: (event) => {
        const has = area.value.includes(text);
        area.value = has
          ? area.value.replace(text, '').replace(/\s*·\s*·\s*/g, ' · ').replace(/^\s*·\s*|\s*·\s*$/g, '').trim()
          : (area.value.trim() ? `${area.value.trim()} · ${text}` : text);
        event.currentTarget.setAttribute('aria-pressed', has ? 'false' : 'true');
      },
    },
  }));

  const result = await openSheet({
    title: `Note · ${exercise.name}`,
    text: 'Saved with this session. It shows up on this exercise next time, in History and in backups.',
    body: [area, el('div.chip-row', {}, chips)],
    actions: [
      { label: 'Save note', value: 'save', tone: 'primary' },
      entry.notes ? { label: 'Delete note', value: 'clear', tone: 'plain' } : null,
      { label: 'Cancel', value: null, tone: 'plain' },
    ].filter(Boolean),
  });

  if (!result) return false;
  await sessionService.setEntryNote(sessionId, exercise.id, result === 'clear' ? '' : area.value);
  return true;
}

/** Pinned setup note: shows on this exercise every session until changed. */
export async function openPinnedNoteSheet(exerciseId, name) {
  const existing = exerciseNotes.getPinnedNote(exerciseId);
  const area = el('textarea.input', {
    rows: 3,
    maxLength: 300,
    placeholder: 'Setup that never changes — "Seat 4, back pad 2", "Use the left Smith rack", "Elbows tucked"',
    'aria-label': `Pinned note for ${name}`,
  });
  area.value = existing?.text ?? '';

  const result = await openSheet({
    title: `Pinned note · ${name}`,
    text: 'Shown at the top of this exercise every time you train it.',
    body: [area],
    actions: [
      { label: 'Pin', value: 'save', tone: 'primary' },
      existing ? { label: 'Unpin', value: 'clear', tone: 'plain' } : null,
      { label: 'Cancel', value: null, tone: 'plain' },
    ].filter(Boolean),
  });
  if (!result) return false;
  await exerciseNotes.setPinnedNote(exerciseId, result === 'clear' ? '' : area.value);
  return true;
}

/**
 * Paint the notes area of a card: pinned setup note, last session's note for
 * this movement, and today's note.
 */
export function paintNotes(host, { exercise, entry, session, onChange }) {
  const performedId = entry.substitution?.performedId ?? exercise.id;
  const pinned = exerciseNotes.getPinnedNote(performedId);
  const last = sessionService.getLastEntryNote(performedId, { excludeSessionId: session.id });

  replace(host, [
    pinned
      ? el('div.pinned-note', {}, [
          icon('pin', { size: 14 }),
          el('span', { text: pinned.text }),
          el('button', {
            type: 'button', text: 'Edit',
            on: { click: async () => { if (await openPinnedNoteSheet(performedId, entry.substitution?.label ?? exercise.name)) onChange(); } },
          }),
        ])
      : null,
    last && !entry.notes
      ? el('div.last-note', {}, [
          icon('history', { size: 14 }),
          el('span', { text: `${relativeDay(last.date)}: ${last.text}` }),
        ])
      : null,
    entry.notes
      ? el('div.entry-note', {}, [
          icon('note', { size: 14 }),
          el('span', { text: entry.notes, style: { whiteSpace: 'pre-line' } }),
          el('button', {
            type: 'button', text: 'Edit',
            on: { click: async () => { if (await openEntryNoteSheet(session.id, exercise, entry)) onChange(); } },
          }),
        ])
      : null,
  ].filter(Boolean));
}

/** The always-present toolbar: machine tag (when relevant), swap, note, pin. */
export function toolbar({ exercise, entry, session, onChange, machineButton = null }) {
  const performedId = entry.substitution?.performedId ?? exercise.id;
  const pinned = exerciseNotes.getPinnedNote(performedId);
  const button = (iconName, label, has, title, onClick) => el('button.tag-btn', {
    type: 'button',
    dataset: { has: has ? 'true' : 'false' },
    title,
    on: { click: onClick },
  }, [icon(iconName, { size: 13 }), el('span', { text: label })]);

  return el('div.ex-toolbar', {}, [
    machineButton,
    button('swap', entry.substitution ? entry.substitution.label : 'Swap', Boolean(entry.substitution),
      'Do a different movement in this slot — any exercise, or create one',
      async () => { if (await openSwapSheet(session.id, exercise, entry)) onChange({ full: true }); }),
    button('note', entry.notes ? 'Note ✓' : 'Note', Boolean(entry.notes),
      'Add a note for this exercise today',
      async () => { if (await openEntryNoteSheet(session.id, exercise, entry)) onChange(); }),
    button('pin', pinned ? 'Pinned' : 'Pin setup', Boolean(pinned),
      'A setup note that shows every time',
      async () => { if (await openPinnedNoteSheet(performedId, entry.substitution?.label ?? exercise.name)) onChange(); }),
  ].filter(Boolean));
}

/* --- Session bar --------------------------------------------------------- */

let clockTimer = null;

export function sessionBar(session, { onFinish }) {
  const clock = el('span.session-bar__clock', { text: '0:00' });
  const meta = el('span.session-bar__meta');
  const fill = el('div.session-bar__fill');
  const bar = el('div.session-bar', { id: 'session-bar' }, [
    el('div.session-bar__row', {}, [
      icon('timer', { size: 18 }),
      clock,
      meta,
      el('span.spacer'),
      el('button.btn.btn--primary.btn--sm', { type: 'button', text: 'Finish', on: { click: onFinish } }),
    ]),
    el('div.session-bar__track', {}, [fill]),
  ]);
  bar._refs = { clock, meta, fill, startedAt: session.startedAt };
  updateSessionBar(session.id, bar);
  return bar;
}

export function updateSessionBar(sessionId, node = document.getElementById('session-bar')) {
  if (!node?._refs) return;
  const session = sessionService.getSessionById(sessionId);
  if (!session) return;
  const completion = sessionService.getSessionCompletion(session);
  node._refs.meta.textContent = `${completion.done}/${completion.total} sets`;
  node._refs.fill.style.width = `${completion.percent}%`;
  tickClock(node);
}

function tickClock(node) {
  const started = Date.parse(node._refs.startedAt ?? '');
  if (!Number.isFinite(started)) { node._refs.clock.textContent = '—'; return; }
  const seconds = Math.max(0, Math.round((Date.now() - started) / 1000));
  node._refs.clock.textContent = seconds >= 3600
    ? `${Math.floor(seconds / 3600)}:${formatClock(seconds % 3600).padStart(5, '0')}`
    : formatClock(seconds);
}

export function startSessionClock() {
  stopSessionClock();
  clockTimer = setInterval(() => {
    const node = document.getElementById('session-bar');
    if (node?._refs) tickClock(node);
  }, 1000);
}

export function stopSessionClock() {
  if (clockTimer) clearInterval(clockTimer);
  clockTimer = null;
}

/* --- Finish: feel + session note ---------------------------------------- */

const FEELS = [
  { value: 1, emoji: '😫', label: 'Awful' },
  { value: 2, emoji: '😕', label: 'Flat' },
  { value: 3, emoji: '🙂', label: 'OK' },
  { value: 4, emoji: '💪', label: 'Good' },
  { value: 5, emoji: '🔥', label: 'Great' },
];

/** Ask for a feel rating and session note. Always resolves true. */
export async function openFeelSheet(sessionId) {
  const session = sessionService.getSessionById(sessionId);
  let rating = session?.rating ?? null;
  const buttons = FEELS.map((feel) => el('button', {
    type: 'button',
    'aria-pressed': feel.value === rating ? 'true' : 'false',
    'aria-label': feel.label,
    on: {
      click: (event) => {
        rating = feel.value;
        for (const b of buttons) b.setAttribute('aria-pressed', b === event.currentTarget ? 'true' : 'false');
      },
    },
  }, [document.createTextNode(feel.emoji), el('span', { text: feel.label })]));

  const area = el('textarea.input', {
    rows: 3,
    maxLength: 800,
    placeholder: 'Sleep, food, energy, anything odd about today (optional)',
    'aria-label': 'Session note',
  });
  area.value = session?.notes ?? '';

  const result = await openSheet({
    title: 'How did that feel?',
    text: 'Optional, but it is what turns a log into a training diary — the coach reads it alongside the numbers.',
    body: [el('div.rating', {}, buttons), el('div', { style: { marginTop: 'var(--s-3)' } }, [area])],
    actions: [
      { label: 'Save & finish', value: 'save', tone: 'primary' },
      { label: 'Skip', value: 'skip', tone: 'plain' },
    ],
  });
  // Dismissing is the same as Skip: finishing must never be blocked by a diary.
  if (result === 'save') await sessionService.setSessionNote(sessionId, { notes: area.value, rating });
  return true;
}

/* --- Next up, for the audio coach --------------------------------------- */

/**
 * After completing set `setIndex` of `exerciseId`, what comes next?
 * Uses the session order, skipping finished entries.
 */
export function announceNextUp(sessionId, exerciseId, setIndex) {
  const session = sessionService.getSessionById(sessionId);
  if (!session) return;
  const nameOf = (entry) => entry.substitution?.label ?? programService.getExercise(entry.exerciseId)?.name ?? 'next exercise';
  const index = session.entries.findIndex((entry) => entry.exerciseId === exerciseId);
  const entry = session.entries[index];
  const remaining = (entry?.sets ?? []).findIndex((set, i) => i !== setIndex && !set.completed);
  if (remaining >= 0) {
    audioCoach.setNextUp({ name: nameOf(entry), setNumber: remaining + 1 });
    return;
  }
  for (const next of [...session.entries.slice(index + 1), ...session.entries.slice(0, index)]) {
    const open = (next.sets ?? []).findIndex((set) => !set.completed);
    if (open >= 0) {
      audioCoach.setNextUp({ name: nameOf(next), setNumber: open + 1 });
      return;
    }
  }
  audioCoach.setNextUp(null);
}

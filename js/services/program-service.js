/**
 * program-service.js — Reads the training program from /data/workouts.json.
 *
 * The program is *reference data*, not user data: it is fetched, never
 * written. Dropping in a new `workouts.json` replaces the whole program
 * without touching a line of code or a byte of logged history — which is why
 * nothing here is hardcoded and why sessions store the exercise `id` they
 * were logged against.
 */

import * as db from './db.js';
import { COLLECTIONS } from './db.js';
import { isoWeekday, today, daysBetween, addDays } from '../core/format.js';

const PROGRAM_URL = new URL('../../data/workouts.json', import.meta.url);

let program = null;
let exerciseIndex = new Map();   // exerciseId -> { exercise, day }
let retiredIndex = new Map();    // exerciseId -> exercise (no longer prescribed)
let substituteIndex = new Map(); // exerciseId -> exercise (performed in place of one)

/**
 * Fetch and index the program. Called once during boot.
 * @throws {Error} if the program cannot be loaded — the app cannot run
 *                 without it, so failing loudly beats a blank Workout page.
 */
export async function load() {
  if (program) return program;

  const response = await fetch(PROGRAM_URL, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Could not load the training program (HTTP ${response.status}).`);
  }

  const data = await response.json();
  validate(data);

  program = data;
  exerciseIndex = new Map();
  for (const day of data.days) {
    for (const exercise of day.exercises) {
      exerciseIndex.set(exercise.id, { exercise, day });
    }
  }

  retiredIndex = new Map();
  for (const exercise of data.retiredExercises ?? []) {
    retiredIndex.set(exercise.id, exercise);
  }

  substituteIndex = new Map();
  for (const exercise of data.substituteExercises ?? []) {
    substituteIndex.set(exercise.id, exercise);
  }

  return program;
}

/** Reject a malformed program early, with a message that says what is wrong. */
function validate(data) {
  if (!data || typeof data !== 'object') throw new Error('workouts.json is not an object.');
  if (!Array.isArray(data.days) || data.days.length === 0) {
    throw new Error('workouts.json has no "days" array.');
  }
  for (const day of data.days) {
    if (!day.id) throw new Error('A day in workouts.json is missing "id".');
    if (!Array.isArray(day.exercises)) {
      throw new Error(`Day "${day.id}" is missing an "exercises" array.`);
    }
    for (const exercise of day.exercises) {
      if (!exercise.id || !exercise.name) {
        throw new Error(`An exercise in "${day.id}" is missing "id" or "name".`);
      }
      if (!exercise.reps || typeof exercise.reps.min !== 'number') {
        throw new Error(`Exercise "${exercise.id}" is missing a numeric reps.min.`);
      }
    }
  }

  if (data.retiredExercises !== undefined && !Array.isArray(data.retiredExercises)) {
    throw new Error('workouts.json has a "retiredExercises" that is not an array.');
  }
  for (const exercise of data.retiredExercises ?? []) {
    if (!exercise.id || !exercise.name) {
      throw new Error('A retired exercise in workouts.json is missing "id" or "name".');
    }
  }

  if (data.substituteExercises !== undefined && !Array.isArray(data.substituteExercises)) {
    throw new Error('workouts.json has a "substituteExercises" that is not an array.');
  }
  for (const exercise of data.substituteExercises ?? []) {
    if (!exercise.id || !exercise.name) {
      throw new Error('A substitute exercise in workouts.json is missing "id" or "name".');
    }
    if (!exercise.reps || typeof exercise.reps.min !== 'number') {
      throw new Error(`Substitute "${exercise.id}" is missing a numeric reps.min.`);
    }
  }

  // Every substitution offered has to resolve to something that knows what its
  // own numbers mean, or a substituted entry becomes a slug with unlabelled
  // loads — the exact failure `retiredExercises` exists to prevent.
  const known = new Set([
    ...data.days.flatMap((day) => day.exercises.map((exercise) => exercise.id)),
    ...(data.retiredExercises ?? []).map((exercise) => exercise.id),
    ...(data.substituteExercises ?? []).map((exercise) => exercise.id),
  ]);
  for (const day of data.days) {
    for (const exercise of day.exercises) {
      for (const option of exercise.substitutions ?? []) {
        if (!option.id || !known.has(option.id)) {
          throw new Error(
            `Exercise "${exercise.id}" offers substitution "${option?.id}", which no day, `
            + 'retired entry or substituteExercises entry defines.'
          );
        }
      }
    }
  }
}

export function getProgram() {
  if (!program) throw new Error('[program] load() must be awaited before use.');
  return program;
}

export function getDays() {
  return getProgram().days;
}

/** All days that actually involve lifting. */
export function getTrainingDays() {
  return getDays().filter((day) => day.type === 'training');
}

export function getDayById(dayId) {
  return getDays().find((day) => day.id === dayId) ?? null;
}

/** The scheduled day for an ISO weekday (1 = Monday … 7 = Sunday). */
export function getDayByWeekday(weekday) {
  return getDays().find((day) => day.weekday === weekday) ?? null;
}

/** Whatever today's calendar weekday maps to in the split. */
export function getTodayDay(dayKey = today()) {
  const moved = getScheduleChanges().find((item) => item.targetDate === dayKey && item.status !== 'skipped');
  if (moved) return getDayById(moved.dayId);
  const regular = getDayByWeekday(isoWeekday(dayKey));
  if (getScheduleChanges().some((item) => item.dayId === regular?.id && item.scheduledDate === dayKey)) return null;
  return getDayByWeekday(isoWeekday(dayKey));
}

export function getScheduleChanges() {
  return db.read(COLLECTIONS.PROFILE).scheduleChanges ?? [];
}

export async function changeSchedule(dayId, scheduledDate, targetDate = null, status = 'rescheduled') {
  if (getDayById(dayId)?.type !== 'training') throw new Error('Choose a training day.');
  if (!['rescheduled', 'skipped', 'reset'].includes(status)) throw new Error('Unknown schedule action.');
  const valid = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
  if (!valid(scheduledDate) || (status === 'rescheduled' && !valid(targetDate))) throw new Error('Choose a valid date.');
  if (isoWeekday(scheduledDate) !== getDayById(dayId).weekday) throw new Error('Choose the original weekday for this workout.');
  return db.update(COLLECTIONS.PROFILE, (profile) => ({
    ...profile,
    scheduleChanges: [...(profile.scheduleChanges ?? []).filter((item) =>
      item.dayId !== dayId || item.scheduledDate !== scheduledDate),
    ...(status === 'reset' ? [] : [{ dayId, scheduledDate, targetDate: status === 'skipped' ? null : targetDate, status }])],
  }));
}

/** Optional dated overrides travel with the existing profile backup. */
export function getDeloadPeriod(dayKey = today()) {
  return [...(db.read(COLLECTIONS.PROFILE).deloadOverrides ?? [])].reverse()
    .find((item) => dayKey >= item.start && dayKey <= item.end) ?? null;
}

export async function setDeloadPlan(action, dayKey = today(), endDate = addDays(dayKey, 6)) {
  const valid = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date;
  if (!valid(dayKey) || !valid(endDate) || endDate < dayKey) throw new Error('Choose a valid deload period.');
  const active = getDeloadPeriod(dayKey);
  const wave = getTrainingWeek(dayKey);
  const weekEnd = addDays(dayKey, 6 - (wave.dayCount % 7));
  const stopEnd = [endDate, weekEnd, active?.end ?? dayKey].sort().at(-1);
  let ranges;
  if (action === 'start') ranges = [{ start: dayKey, end: endDate, isDeload: true }];
  else if (action === 'extend') {
    if (!wave.isDeload) throw new Error('Start a deload before extending it.');
    const end = active?.isDeload ? active.end : weekEnd;
    ranges = [{ start: active?.isDeload ? active.start : dayKey, end: addDays(end, 7), isDeload: true }];
  } else if (action === 'postpone') ranges = [
    { start: dayKey, end: stopEnd, isDeload: false },
    { start: addDays(dayKey, 7), end: addDays(dayKey, 13), isDeload: true },
  ];
  else if (action === 'end' || action === 'skip') ranges = [{ start: dayKey, end: stopEnd, isDeload: false }];
  else throw new Error('Unknown deload action.');
  return db.update(COLLECTIONS.PROFILE, (profile) => ({ ...profile,
    deloadOverrides: [...(profile.deloadOverrides ?? []), ...ranges],
  }));
}

/** Count unique due occurrences, including moves across week boundaries. */
/**
 * Scheduled workouts due in [start, end] and how many were done.
 *
 * Each session is paired with the one slot it belongs to (its stored
 * schedule, or the nearest scheduled date for its day). `creditUntil` lets a
 * late make-up performed after `end` still credit its slot inside the period:
 * Sunday's workout trained on Monday belongs to Sunday's week. Without it that
 * session counted for no week at all (its slot is outside the next week), which
 * undercounted weekly consistency and broke streaks. Defaults to `end`, so a
 * review never reads history from after its own end date.
 */
export function getScheduleCompletion(start, end, { creditUntil = end } = {}) {
  const profile = db.read(COLLECTIONS.PROFILE);
  const changes = getScheduleChanges();
  const due = new Map();
  const add = (dayId, date, target = date, skipped = false) => {
    if (!skipped && target >= start && target <= end && (!profile.programStartDate || target >= profile.programStartDate)) due.set(`${dayId}:${date}`, { dayId, date });
  };
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const day = getDayByWeekday(isoWeekday(date));
    if (day?.type !== 'training') continue;
    if (!changes.some((item) => item.dayId === day.id && item.scheduledDate === date)) add(day.id, date);
  }
  for (const item of changes) add(item.dayId, item.scheduledDate, item.targetDate, item.status === 'skipped');
  const doneKeys = new Set();
  for (const session of db.read(COLLECTIONS.SESSIONS)) {
    if (session.status !== 'completed' || session.date > creditUntil || !(session.entries ?? []).some((entry) => (entry.sets ?? []).some((set) => set.completed))) continue;
    if (session.schedule?.status === 'extra') continue;
    const date = session.schedule?.scheduledDate ?? getScheduleFit(session.dayId, session.date, false).scheduledDate;
    const key = `${session.dayId}:${date}`;
    if (due.has(key)) doneKeys.add(key);
  }
  return { done: doneKeys.size, scheduled: due.size,
    outstanding: [...due].filter(([key]) => !doneKeys.has(key)).map(([, item]) => ({ day: getDayById(item.dayId), fit: getScheduleFit(item.dayId, end) })) };
}

/**
 * Look up an exercise across every day, then across the retired list.
 *
 * The fallback exists because sessions store exercise *ids*: dropping a
 * movement from the split would otherwise turn every session that logged it
 * into a raw slug with no loading convention attached, so "150" on a barbell
 * squat would stop reading as "+150 kg plates". A retired definition is not
 * prescribed anywhere and never appears in a day, but it still knows what its
 * own numbers meant, which is what history and PRs need from it.
 */
export function getExercise(exerciseId) {
  return exerciseIndex.get(exerciseId)?.exercise
    ?? retiredIndex.get(exerciseId)
    ?? substituteIndex.get(exerciseId)
    ?? getCustomExercise(exerciseId)
    ?? null;
}

/* --- Custom exercises ---------------------------------------------------
   Movements the user creates on the gym floor: "Smith machine lunge" when the
   dumbbells are taken. The program document still decides what is
   *prescribed*; this only lets a performed movement have a name and a loading
   convention without editing workouts.json. A custom movement is always
   logged as a substitution in a planned slot, so the slot keeps its adherence
   and the custom movement keeps its own load series (never compared with the
   planned movement's numbers).
   ====================================================================== */

export const CUSTOM_PREFIX = 'custom-';

/** Load conventions per equipment, mirroring what the program uses. */
const EQUIPMENT_CONVENTIONS = {
  dumbbell:        { loadType: 'per-hand', loadEntry: 'total-both' },
  barbell:         { loadType: 'total', loadEntry: 'plates' },
  'smith-machine': { loadType: 'total', loadEntry: 'plates' },
  machine:         { loadType: 'total', loadEntry: 'machine' },
  cable:           { loadType: 'total', loadEntry: 'machine' },
  bodyweight:      { loadType: 'bodyweight-plus-added', loadEntry: 'bodyweight-plus-added' },
  other:           { loadType: 'total', loadEntry: 'machine' },
};

export const CUSTOM_EQUIPMENT = [
  { id: 'smith-machine', label: 'Smith machine' },
  { id: 'dumbbell', label: 'Dumbbells' },
  { id: 'barbell', label: 'Barbell' },
  { id: 'machine', label: 'Machine' },
  { id: 'cable', label: 'Cable' },
  { id: 'bodyweight', label: 'Bodyweight' },
  { id: 'other', label: 'Other' },
];

export function isCustomExercise(exerciseId) {
  return typeof exerciseId === 'string' && exerciseId.startsWith(CUSTOM_PREFIX);
}

function customRecords() {
  try {
    return db.read(COLLECTIONS.CUSTOM_EXERCISES) ?? [];
  } catch {
    return [];
  }
}

/**
 * Resolve a stored custom record into a full exercise definition. Rep range,
 * rest and progression are inherited from the slot it was created for, so the
 * engine can prescribe it exactly like the planned movement — on its own
 * numbers.
 */
function hydrateCustom(record) {
  if (!record) return null;
  const template = exerciseIndex.get(record.substituteFor)?.exercise
    ?? retiredIndex.get(record.substituteFor)
    ?? null;
  const convention = EQUIPMENT_CONVENTIONS[record.equipment] ?? EQUIPMENT_CONVENTIONS.other;
  const isMachine = convention.loadEntry === 'machine';

  return {
    id: record.id,
    name: record.name,
    custom: true,
    substituteFor: record.substituteFor ?? null,
    equipment: record.equipment ?? 'other',
    loadType: convention.loadType,
    loadEntry: convention.loadEntry,
    category: template?.category ?? 'isolation',
    primaryMuscles: record.primaryMuscles?.length ? record.primaryMuscles : (template?.primaryMuscles ?? []),
    secondaryMuscles: template?.secondaryMuscles ?? [],
    sets: template?.sets ?? 3,
    reps: template?.reps ?? { min: 8, max: 12, perSide: false, label: '8-12' },
    rest: template?.rest ?? { seconds: 90, label: '90 sec' },
    progression: {
      mode: convention.loadEntry === 'bodyweight-plus-added' ? 'reps-first' : 'weight',
      increment: template?.progression?.increment ?? { min: 2, max: 2.5 },
      label: template?.progression?.label ?? '+2-2.5 kg',
    },
    intensityTechniquesAllowed: template?.intensityTechniquesAllowed ?? false,
    loadContext: isMachine ? { supported: true, machineLabel: 'Machine', note: 'The reading on this machine.' } : undefined,
    cues: record.note ? [record.note] : [],
    notes: record.note ?? '',
  };
}

export function getCustomExercise(exerciseId) {
  if (!isCustomExercise(exerciseId)) return null;
  return hydrateCustom(customRecords().find((record) => record.id === exerciseId));
}

export function getCustomExercises() {
  return customRecords().map(hydrateCustom).filter(Boolean);
}

/**
 * Create (or reuse, by name) a custom movement for a planned slot.
 * @returns the hydrated exercise
 */
export async function createCustomExercise({ name, equipment = 'other', substituteFor = null, note = '' }) {
  const clean = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!clean) throw new Error('Give the exercise a name.');
  const existing = customRecords().find((record) =>
    record.name.toLowerCase() === clean.toLowerCase() && record.equipment === equipment);
  if (existing) return hydrateCustom(existing);

  const base = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'exercise';
  let id = `${CUSTOM_PREFIX}${base}`;
  const taken = new Set(customRecords().map((record) => record.id));
  for (let n = 2; taken.has(id); n += 1) id = `${CUSTOM_PREFIX}${base}-${n}`;

  const record = {
    id, name: clean, equipment, substituteFor, note: String(note ?? '').trim(),
    createdAt: new Date().toISOString(),
  };
  await db.write(COLLECTIONS.CUSTOM_EXERCISES, [...customRecords(), record]);
  return hydrateCustom(record);
}

export async function deleteCustomExercise(exerciseId) {
  await db.write(COLLECTIONS.CUSTOM_EXERCISES, customRecords().filter((record) => record.id !== exerciseId));
}

/**
 * Everything that may be performed in a planned slot, grouped for the swap
 * sheet: the program's declared stand-ins, custom movements made for this slot
 * (or any slot), and other program exercises that train the same muscles.
 */
export function getSwapOptions(exercise) {
  const declared = getSubstitutions(exercise).map((option) => ({
    id: option.id,
    label: option.label ?? getExercise(option.id)?.name ?? option.id,
    note: option.note ?? null,
    comparableLoad: substitutionComparesLoad(option),
    kind: 'declared',
  }));
  const declaredIds = new Set(declared.map((option) => option.id));

  const custom = getCustomExercises()
    .filter((item) => !declaredIds.has(item.id))
    .sort((a, b) => Number(b.substituteFor === exercise.id) - Number(a.substituteFor === exercise.id))
    .map((item) => ({
      id: item.id,
      label: item.name,
      note: item.substituteFor === exercise.id ? 'Your custom swap for this slot' : 'Custom exercise',
      comparableLoad: false,
      kind: 'custom',
    }));

  const muscles = new Set(exercise.primaryMuscles ?? []);
  const program = getAllExercises()
    .filter((item) => item.id !== exercise.id && !declaredIds.has(item.id) && !isWarmupOnly(item))
    .map((item) => ({ item, overlap: (item.primaryMuscles ?? []).filter((m) => muscles.has(m)).length }))
    .filter(({ overlap }) => overlap > 0)
    .sort((a, b) => b.overlap - a.overlap)
    .map(({ item }) => ({
      id: item.id,
      label: item.name,
      note: `From ${getExerciseDay(item.id)?.label ?? 'the program'} · uses its own history`,
      comparableLoad: false,
      kind: 'program',
    }));

  return { declared, custom, program };
}

/** The day an exercise belongs to. Null for a retired movement. */
export function getExerciseDay(exerciseId) {
  return exerciseIndex.get(exerciseId)?.day ?? null;
}

/** Every exercise the program currently prescribes. Excludes retired ones. */
export function getAllExercises() {
  return [...exerciseIndex.values()].map(({ exercise }) => exercise);
}

/** Movements that were dropped from the split but still have history. */
export function getRetiredExercises() {
  return [...retiredIndex.values()];
}

/** Is this id a movement the program no longer prescribes? */
export function isRetired(exerciseId) {
  return retiredIndex.has(exerciseId) && !exerciseIndex.has(exerciseId);
}

/** Movements that exist only as stand-ins for a planned exercise. */
export function getSubstituteExercises() {
  return [...substituteIndex.values()];
}

/** Is this id a stand-in rather than a prescribed movement? */
export function isSubstitute(exerciseId) {
  return substituteIndex.has(exerciseId) && !exerciseIndex.has(exerciseId);
}

/* --- Substitutions ------------------------------------------------------
   A substitution is *performed work in a planned slot*, not a skipped
   exercise. The program lists which stand-ins are acceptable for which
   movements, and whether their loads may be compared — for a different cable
   attachment the answer is no, and saying so is the whole point.
   ====================================================================== */

/** Stand-ins the program accepts for one exercise. */
export function getSubstitutions(exercise) {
  return Array.isArray(exercise?.substitutions) ? exercise.substitutions : [];
}

/** One named substitution option, resolved against the program. */
export function getSubstitution(exercise, substituteId) {
  return getSubstitutions(exercise).find((option) => option.id === substituteId) ?? null;
}

/**
 * Whether a substitution's loads may be read on the same scale as the planned
 * movement's. Defaults to false: two attachments on the same stack are two
 * scales, and assuming otherwise is how a grip change becomes a strength gain.
 */
export function substitutionComparesLoad(option) {
  return option?.comparableLoad === true;
}

/* --- Load context ------------------------------------------------------- */

/**
 * The machine-tagging declaration for an exercise, or null where tagging makes
 * no sense. A dumbbell is a dumbbell everywhere; only an arbitrary stack
 * reading needs to say which stack it came off.
 */
export function getLoadContext(exercise) {
  const context = exercise?.loadContext;
  return context?.supported ? context : null;
}

export function supportsLoadContext(exercise) {
  return getLoadContext(exercise) !== null;
}

/** Attachment choices for an exercise, or an empty array where there are none. */
export function getAttachments(exercise) {
  const context = getLoadContext(exercise);
  return Array.isArray(context?.attachments) ? context.attachments : [];
}

/** Tempo guidance, where the program gives any. */
export function getTempo(exercise) {
  return exercise?.tempo ?? null;
}

/** Is this movement held at its load rather than progressed? */
export function isMaintained(exercise) {
  return exercise?.progression?.mode === 'maintain';
}

/**
 * Total **working** sets prescribed for a day.
 *
 * Pre-workout warm-up movements are excluded. The push-ups before a chest
 * session are real work but they are not chest working sets, and counting them
 * would inflate every set total, every completion percentage and every volume
 * figure that quotes one.
 */
export function countSets(day) {
  return (day?.exercises ?? [])
    .filter((exercise) => !isWarmupOnly(exercise))
    .reduce((sum, exercise) => sum + (exercise.sets ?? 0), 0);
}

/** Exercises that count towards the prescription. */
export function getWorkingExercises(day) {
  return (day?.exercises ?? []).filter((exercise) => !isWarmupOnly(exercise));
}

/** Optional pre-workout warm-up movements, in order. */
export function getWarmupExercises(day) {
  return (day?.exercises ?? []).filter(isWarmupOnly);
}

/**
 * A movement that exists only as a warm-up: it has no working sets, never
 * drives progression, and contributes no hypertrophy volume.
 */
export function isWarmupOnly(exercise) {
  return Boolean(exercise?.warmupOnly) || exercise?.role === 'pre-workout-warmup';
}

/** Does the program prescribe ramp-up sets for this movement? */
export function supportsRamp(exercise) {
  return Boolean(exercise?.warmup?.supported);
}

/** How many ramp-up sets the program suggests, before the user's preference. */
export function rampSetCount(exercise) {
  return Number(exercise?.warmup?.rampSets) || 3;
}

/**
 * Whether drop sets and failure work are offered on this movement.
 *
 * Defaults follow the program's `intensity.defaultAllowedFor`: isolation and
 * core work yes, main compounds no. An explicit flag on the exercise wins. This
 * is a default, not a prohibition — the brief is explicit that failure training
 * is the user's choice, so the UI still offers an override.
 */
export function allowsIntensityTechniques(exercise) {
  if (typeof exercise?.intensityTechniquesAllowed === 'boolean') {
    return exercise.intensityTechniquesAllowed;
  }
  const allowed = getProgram().progression?.intensity?.defaultAllowedFor ?? ['isolation', 'core'];
  return allowed.includes(exercise?.category);
}

/** Pain-aware movements accept fewer reps, an early stop or a substitution. */
export function isPainAware(exercise) {
  return Boolean(exercise?.painAware);
}

/** Substitutions offered when a movement is stopped for discomfort. */
export function getAlternatives(exercise) {
  return Array.isArray(exercise?.alternatives) ? exercise.alternatives : [];
}

/** Program-wide intensity-technique guidance, for display. */
export function getIntensityRules() {
  return getProgram().progression?.intensity ?? null;
}

/** Program-wide warm-up guidance, for display. */
export function getWarmupRules() {
  return getProgram().progression?.warmup ?? null;
}

/** Program-wide progression rules, for display and for the engine. */
export function getProgressionRules() {
  return getProgram().progression;
}

export function getUnits() {
  return getProgram().program?.units ?? 'kg';
}

/**
 * The program's own body-weight goal, used when the profile has none.
 *
 * The goal belongs in the program document — it is part of the plan, not a
 * device preference — but an explicit entry in Settings still wins, so it can
 * be changed without editing JSON.
 */
export function getProgramGoalWeightKg() {
  return getProgram().program?.goals?.bodyWeightKg ?? null;
}

/* --- Training calendar -------------------------------------------------- */

/**
 * Where the user is in the 4-week wave.
 *
 * `programStartDate` is set on the first completed workout rather than on
 * install, so opening the app and not training does not burn Week 1. Until
 * then everything reads as Week 1, Day 1.
 *
 * @returns {{week: number, waveWeek: number, isDeload: boolean, startDate: string|null, dayCount: number}}
 */
export function getTrainingWeek(dayKey = today()) {
  const profile = db.read(COLLECTIONS.PROFILE);
  const startDate = profile.programStartDate;
  const wave = getProgram().program?.wave ?? { loadingWeeks: 4, deloadWeek: 5 };
  const cycleLength = wave.deloadWeek ?? (wave.loadingWeeks + 1);
  const override = [...(profile.deloadOverrides ?? [])].reverse().find((item) => dayKey >= item.start && dayKey <= item.end);

  if (!startDate) {
    return { week: 1, waveWeek: 1, isDeload: override?.isDeload ?? false, scheduledDeload: false, startDate: null, dayCount: 0 };
  }

  const dayCount = Math.max(0, daysBetween(startDate, dayKey));
  const week = Math.floor(dayCount / 7) + 1;
  const waveWeek = ((week - 1) % cycleLength) + 1;

  return {
    week,
    waveWeek,
    isDeload: override?.isDeload ?? (waveWeek === cycleLength),
    scheduledDeload: waveWeek === cycleLength,
    startDate,
    dayCount,
  };
}

/* --- Where a workout sits against its scheduled day --------------------
   The split is a weekly template, not a contract. Rish misses a Tuesday and
   trains chest on Wednesday; the program's own missed-day rules say to treat
   the split as rolling rather than calendar-locked. So the app has to be able
   to hold two facts about one session at once: the day it was *scheduled* for,
   and the day it was actually *done*.

   Everything here is derived from those two, never stored twice. `dayId` and
   `date` are already on every session, so an old session gets its schedule
   reading for free and no migration has to invent one.
   ====================================================================== */

/** How a session's date relates to the day it was scheduled for. */
export const SCHEDULE_STATUS = {
  ON_DAY: 'on-day',     // trained on its own weekday
  LATE:   'late',       // caught up after the fact
  EARLY:  'early',      // brought forward
  EXTRA:  'extra',      // a second session of the same day in one week
};

/**
 * Where `dateKey` sits relative to the weekday `dayId` is scheduled on.
 *
 * The occurrence chosen is the *nearest* one, which is what makes Sunday's
 * session logged on Monday read as one day late rather than six days early.
 * Ties break towards `late`, because a caught-up session is far more common
 * than one brought forward by half a week.
 *
 * @returns {{
 *   status: string, offsetDays: number, scheduledWeekday: number|null,
 *   scheduledDate: string|null, label: string,
 * }}
 */
export function getScheduleFit(dayId, dateKey = today(), useChanges = true) {
  const day = getDayById(dayId);
  const scheduledWeekday = day?.weekday ?? null;

  if (!scheduledWeekday) {
    return {
      status: SCHEDULE_STATUS.ON_DAY,
      offsetDays: 0,
      scheduledWeekday: null,
      scheduledDate: null,
      label: 'Unscheduled',
    };
  }

  const actualWeekday = isoWeekday(dateKey);
  // Signed distance in days, wrapped into (-3.5, 3.5]: the nearest occurrence
  // of that weekday to this date.
  let offsetDays = actualWeekday - scheduledWeekday;
  if (offsetDays > 3) offsetDays -= 7;
  if (offsetDays < -3) offsetDays += 7;

  let scheduledDate = addDays(dateKey, -offsetDays);
  if (useChanges) {
    const moved = getScheduleChanges().find((item) => item.dayId === dayId && item.targetDate === dateKey && item.status !== 'skipped');
    if (moved) { scheduledDate = moved.scheduledDate; offsetDays = daysBetween(scheduledDate, dateKey); }
  }
  const status = offsetDays === 0
    ? SCHEDULE_STATUS.ON_DAY
    : (offsetDays > 0 ? SCHEDULE_STATUS.LATE : SCHEDULE_STATUS.EARLY);

  return {
    status,
    offsetDays,
    scheduledWeekday,
    scheduledDate,
    label: describeScheduleFit(status, offsetDays),
  };
}

/** "1 day late", "On its day", "2 days early". */
export function describeScheduleFit(status, offsetDays) {
  if (status === SCHEDULE_STATUS.ON_DAY) return 'On its day';
  if (status === SCHEDULE_STATUS.EXTRA) return 'Extra session';
  const days = Math.abs(offsetDays);
  const noun = days === 1 ? 'day' : 'days';
  return status === SCHEDULE_STATUS.LATE ? `${days} ${noun} late` : `${days} ${noun} early`;
}

/**
 * Every training day, ordered for a "which workout am I doing today" picker.
 *
 * Today's own day first when it is a training day, then the rest of the week in
 * schedule order starting from today. That puts the two most likely answers —
 * "the one I am supposed to do" and "the one I missed yesterday" — at the top,
 * without hiding anything.
 */
export function getTrainingDaysFrom(dayKey = today()) {
  const weekday = isoWeekday(dayKey);
  const days = getTrainingDays();

  return [...days].sort((a, b) => rank(a) - rank(b));

  function rank(day) {
    // Distance forward from today, so today is 0 and yesterday is 6.
    const forward = (day.weekday - weekday + 7) % 7;
    // Yesterday and the day before are the likely catch-ups, so they come
    // straight after today rather than at the end of the week.
    return forward === 0 ? 0 : (forward >= 5 ? forward - 4.5 : forward + 2);
  }
}

/**
 * Deload adjustment for a prescribed set count: roughly 40% fewer sets,
 * never below one (4 -> 2, 3 -> 2, 2 -> 1).
 */
export function deloadSets(sets) {
  const wave = getProgram().program?.wave?.deload;
  const reduction = (wave?.setReductionPercent ?? 40) / 100;
  return Math.max(1, Math.min(sets, Math.round(sets * (1 - reduction))));
}

/** Countdown to the next two-week review. */
export function getReviewCountdown(dayKey = today()) {
  const settings = db.read(COLLECTIONS.SETTINGS);
  const reviews = db.read(COLLECTIONS.REVIEWS);
  const intervalDays =
    settings.reviewIntervalDays ?? getProgram().program?.review?.everyDays ?? 14;

  // Count from the last review if there is one, otherwise from the program
  // start, otherwise there is nothing to count from yet.
  const lastReviewDate = reviews.length
    ? reviews[reviews.length - 1].date
    : db.read(COLLECTIONS.PROFILE).programStartDate;

  if (!lastReviewDate) {
    return { daysRemaining: null, dueDate: null, intervalDays, lastReviewDate: null };
  }

  const elapsed = daysBetween(lastReviewDate, dayKey);
  const daysRemaining = intervalDays - elapsed;

  return {
    daysRemaining,
    dueDate: addDays(lastReviewDate, intervalDays),
    intervalDays,
    lastReviewDate,
    isOverdue: daysRemaining <= 0,
  };
}

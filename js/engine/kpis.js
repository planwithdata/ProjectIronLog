/**
 * kpis.js — The 2.0 performance KPIs. Pure: no storage, no DOM, no globals.
 *
 * Why a new set of KPIs
 * ---------------------
 * The 1.x tiles were "Sessions 47 · Sets 1037 · Volume 52,090 · Consistency
 * 72%". Each is true and none tells you what to do. These replace them with
 * the measures coaches actually steer by:
 *
 *   frequency     sessions per week against the plan, and the streak
 *   hardSets      weekly sets per muscle group (primary = 1, secondary = ½)
 *                 against the 10–20 set evidence range for hypertrophy
 *   strength      median e1RM change per lift, last 4 weeks vs the 4 before,
 *                 like-for-like (same machine, no deloads, no swaps)
 *   load          weekly tonnage trend and the acute:chronic workload ratio
 *   bodyweight    7-day average, rate per week, and whether it is heading
 *                 toward the goal
 *   targetHit     how often the prescription was actually met
 *   duration      median session length, and which day runs long
 *   skipped       movements repeatedly left blank
 *
 * `coachFlags` turns those into a short, ranked list of plain-English actions.
 */

/* --- Muscle groups ------------------------------------------------------ */

export const MUSCLE_GROUPS = [
  { id: 'chest', label: 'Chest', match: ['chest', 'upper chest', 'mid chest', 'lower chest'], range: [10, 20] },
  { id: 'back', label: 'Back', match: ['lats', 'mid back', 'upper back', 'back', 'traps'], range: [10, 20] },
  { id: 'shoulders', label: 'Shoulders', match: ['side delts', 'rear delts', 'front delts', 'delts', 'shoulders'], range: [10, 20] },
  { id: 'biceps', label: 'Biceps', match: ['biceps'], range: [8, 18] },
  { id: 'triceps', label: 'Triceps', match: ['triceps'], range: [8, 18] },
  { id: 'quads', label: 'Quads', match: ['quads'], range: [10, 20] },
  { id: 'hamstrings', label: 'Hamstrings', match: ['hamstrings'], range: [8, 18] },
  { id: 'glutes', label: 'Glutes', match: ['glutes'], range: [8, 18] },
  { id: 'calves', label: 'Calves', match: ['calves'], range: [6, 16] },
  { id: 'abs', label: 'Abs', match: ['abs', 'obliques', 'core'], range: [6, 16] },
];

export function muscleGroupOf(muscle) {
  const key = String(muscle ?? '').trim().toLowerCase();
  return MUSCLE_GROUPS.find((group) => group.match.includes(key))?.id ?? null;
}

/* --- Dates -------------------------------------------------------------- */

const DAY_MS = 86400000;

function parse(key) { return Date.parse(`${key}T00:00:00Z`); }
export function shift(key, days) { return new Date(parse(key) + days * DAY_MS).toISOString().slice(0, 10); }
export function daysBetween(a, b) { return Math.round((parse(b) - parse(a)) / DAY_MS); }
export function mondayOf(key) {
  const day = new Date(parse(key)).getUTCDay(); // 0 Sun
  return shift(key, -((day + 6) % 7));
}

function within(key, from, to) { return key >= from && key <= to; }

/* --- Helpers ------------------------------------------------------------ */

export function median(values) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

function mean(values) {
  const list = values.filter((v) => Number.isFinite(v));
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
}

function round(value, places = 1) {
  if (!Number.isFinite(value)) return null;
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

function completedWorking(entry) {
  return (entry?.sets ?? []).filter((set) => set.completed && (set.reps ?? 0) > 0);
}

/** Lower-median load of completed working sets (same rule as the engine). */
function repeatable(sets) {
  const loads = sets.filter((set) => set.kind !== 'top').map((set) => Number(set.weightKg) || 0).sort((a, b) => a - b);
  if (!loads.length) return null;
  return loads[Math.floor((loads.length - 1) / 2)];
}

/** Mean Epley e1RM across sets performed at the repeatable load. */
export function sessionE1rm(entry) {
  const sets = completedWorking(entry);
  const load = repeatable(sets);
  if (!load) return null;
  const at = sets.filter((set) => Math.abs((Number(set.weightKg) || 0) - load) < 0.01);
  return mean(at.map((set) => load * (1 + set.reps / 30)));
}

function contextKeyOf(entry) {
  const c = entry?.context;
  const parts = [c?.machineId ?? c?.label ?? '', c?.attachment ?? ''].map((p) => String(p).trim().toLowerCase()).filter(Boolean);
  if (entry?.substitution && entry.substitution.comparableLoad !== true) parts.push(`sub:${entry.substitution.performedId}`);
  return parts.join('|') || 'default';
}

/* --- 1. Frequency ------------------------------------------------------- */

export function frequency(sessions, { endKey, plannedPerWeek = 5, weeks = 12 }) {
  const thisMonday = mondayOf(endKey);
  const series = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const start = shift(thisMonday, -7 * i);
    const end = shift(start, 6);
    series.push({ week: start, count: sessions.filter((s) => within(s.date, start, end)).length });
  }
  const last28 = sessions.filter((s) => within(s.date, shift(endKey, -27), endKey)).length;
  const perWeek = round(last28 / 4, 1);

  // Streak of complete weeks (excluding the current, unfinished one) at or
  // above plan minus one — a week with one missed day still counts.
  let streak = 0;
  for (let i = series.length - 2; i >= 0; i -= 1) {
    if (series[i].count >= Math.max(1, plannedPerWeek - 1)) streak += 1;
    else break;
  }
  const last7 = sessions.filter((s) => within(s.date, shift(endKey, -6), endKey)).length;
  return { perWeek, plannedPerWeek, series, streak, last7, thisWeek: series.at(-1)?.count ?? 0 };
}

/* --- 2. Hard sets per muscle ------------------------------------------- */

/**
 * @param {Function} resolve  exerciseId -> exercise definition
 */
export function hardSets(sessions, resolve, { endKey, days = 28 }) {
  const from = shift(endKey, -(days - 1));
  const totals = Object.fromEntries(MUSCLE_GROUPS.map((g) => [g.id, 0]));
  for (const session of sessions) {
    if (!within(session.date, from, endKey)) continue;
    for (const entry of session.entries ?? []) {
      const sets = completedWorking(entry).length;
      if (!sets) continue;
      const ex = resolve(entry.substitution?.performedId ?? entry.exerciseId) ?? resolve(entry.exerciseId);
      if (!ex) continue;
      const credited = new Map();
      for (const m of ex.primaryMuscles ?? []) { const g = muscleGroupOf(m); if (g) credited.set(g, 1); }
      for (const m of ex.secondaryMuscles ?? []) { const g = muscleGroupOf(m); if (g && !credited.has(g)) credited.set(g, 0.5); }
      for (const [g, w] of credited) totals[g] += sets * w;
    }
  }
  const weeks = days / 7;
  return MUSCLE_GROUPS.map((group) => {
    const perWeek = round(totals[group.id] / weeks, 1);
    const [lo, hi] = group.range;
    const zone = perWeek < lo ? 'low' : perWeek > hi ? 'high' : 'ok';
    return { id: group.id, label: group.label, perWeek, range: group.range, zone };
  });
}

/* --- 3. Strength trend -------------------------------------------------- */

export function strengthTrend(sessions, resolve, { endKey, window = 28 }) {
  const recentFrom = shift(endKey, -(window - 1));
  const priorFrom = shift(recentFrom, -window);
  const priorTo = shift(recentFrom, -1);
  const byLift = new Map();

  for (const session of sessions) {
    if (session.isDeload) continue;
    if (!within(session.date, priorFrom, endKey)) continue;
    for (const entry of session.entries ?? []) {
      if (entry.substitution && entry.substitution.comparableLoad !== true) continue;
      const e1rm = sessionE1rm(entry);
      if (!e1rm) continue;
      const key = `${entry.exerciseId}::${contextKeyOf(entry)}`;
      const slot = byLift.get(key) ?? { exerciseId: entry.exerciseId, recent: [], prior: [] };
      (session.date >= recentFrom ? slot.recent : slot.prior).push({ date: session.date, e1rm });
      byLift.set(key, slot);
    }
  }

  const lifts = [];
  for (const slot of byLift.values()) {
    if (!slot.recent.length || !slot.prior.length) continue;
    const recent = Math.max(...slot.recent.map((p) => p.e1rm));
    const prior = Math.max(...slot.prior.map((p) => p.e1rm));
    const change = (recent - prior) / prior;
    // A >35% swing inside 4 weeks on the same tag is a scale change or a
    // mislog, not training; leave it out rather than let it own the median.
    if (Math.abs(change) > 0.35) continue;
    const ex = resolve(slot.exerciseId);
    lifts.push({
      exerciseId: slot.exerciseId,
      name: ex?.name ?? slot.exerciseId,
      category: ex?.category ?? null,
      recent: round(recent, 1),
      prior: round(prior, 1),
      changePct: round(change * 100, 1),
    });
  }
  lifts.sort((a, b) => b.changePct - a.changePct);
  const up = lifts.filter((l) => l.changePct >= 1).length;
  const down = lifts.filter((l) => l.changePct <= -1).length;
  return {
    lifts,
    medianPct: round(median(lifts.map((l) => l.changePct)), 1),
    up,
    down,
    flat: lifts.length - up - down,
    window,
    priorRange: [priorFrom, priorTo],
  };
}

/* --- 4. Load: tonnage and ACWR ----------------------------------------- */

/** @param {Function} volumeOf  session -> working volume in kg */
export function workload(sessions, volumeOf, { endKey, weeks = 12 }) {
  const thisMonday = mondayOf(endKey);
  const series = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const start = shift(thisMonday, -7 * i);
    const end = shift(start, 6);
    series.push({
      week: start,
      kg: Math.round(sessions.filter((s) => within(s.date, start, end)).reduce((sum, s) => sum + (volumeOf(s) || 0), 0)),
    });
  }
  const sum = (from, to) => sessions.filter((s) => within(s.date, from, to)).reduce((t, s) => t + (volumeOf(s) || 0), 0);
  const acute = sum(shift(endKey, -6), endKey);
  const chronic = sum(shift(endKey, -27), endKey) / 4;
  const acwr = chronic > 0 ? round(acute / chronic, 2) : null;
  const complete = series.slice(0, -1);
  const last4 = mean(complete.slice(-4).map((w) => w.kg));
  const prev4 = mean(complete.slice(-8, -4).map((w) => w.kg));
  const changePct = last4 && prev4 ? round(((last4 - prev4) / prev4) * 100, 0) : null;
  return { series, acute: Math.round(acute), chronic: Math.round(chronic), acwr, weeklyAvg: last4 ? Math.round(last4) : null, changePct };
}

/* --- 5. Body weight ----------------------------------------------------- */

export function bodyweight(entries, { endKey, goalKg = null }) {
  const sorted = [...entries].filter((e) => Number.isFinite(Number(e.weightKg))).sort((a, b) => a.date.localeCompare(b.date));
  if (!sorted.length) return null;
  const last = sorted.at(-1);
  const avgAround = (key, span = 7) => mean(sorted.filter((e) => within(e.date, shift(key, -(span - 1)), key)).map((e) => Number(e.weightKg)));
  const current = avgAround(last.date) ?? Number(last.weightKg);
  const thenKey = shift(last.date, -28);
  const earlier = sorted.filter((e) => e.date <= thenKey);
  const then = earlier.length ? avgAround(earlier.at(-1).date) : null;
  const spanDays = earlier.length ? Math.max(7, daysBetween(earlier.at(-1).date, last.date)) : null;
  const ratePerWeek = then !== null && spanDays ? round(((current - then) / spanDays) * 7, 2) : null;
  const toGoal = goalKg ? round(goalKg - current, 1) : null;
  let direction = null;
  if (toGoal !== null && ratePerWeek !== null) {
    if (Math.abs(toGoal) < 0.5) direction = 'at-goal';
    else if (Math.sign(toGoal) === Math.sign(ratePerWeek) && Math.abs(ratePerWeek) >= 0.05) direction = 'toward';
    else if (Math.abs(ratePerWeek) < 0.05) direction = 'flat';
    else direction = 'away';
  }
  const series = sorted.filter((e) => e.date >= shift(endKey, -90)).map((e) => ({ date: e.date, kg: Number(e.weightKg) }));
  return {
    current: round(current, 1),
    latestDate: last.date,
    daysSinceWeighIn: daysBetween(last.date, endKey),
    ratePerWeek,
    toGoal,
    goalKg,
    direction,
    series,
  };
}

/* --- 6. Target hit rate ------------------------------------------------- */

export function targetHit(sessions, { endKey, days = 28 }) {
  const from = shift(endKey, -(days - 1));
  let considered = 0;
  let met = 0;
  let exceeded = 0;
  for (const session of sessions) {
    if (!within(session.date, from, endKey) || session.isDeload) continue;
    for (const entry of session.entries ?? []) {
      if (entry.substitution) continue;
      const targetKg = entry.targetWeightKg;
      const targets = entry.targetReps ?? [];
      if (targetKg === null || targetKg === undefined || !targets.length) continue;
      const done = completedWorking(entry);
      if (!done.length) continue;
      considered += 1;
      const load = repeatable(done) ?? 0;
      const repsOk = targets.every((reps, i) => (done[i]?.reps ?? 0) >= reps);
      if (load >= targetKg - 0.01 && repsOk && done.length >= targets.length) met += 1;
      if (load > targetKg * 1.1) exceeded += 1;
    }
  }
  return {
    considered,
    met,
    ratePct: considered ? Math.round((met / considered) * 100) : null,
    exceededPct: considered ? Math.round((exceeded / considered) * 100) : null,
  };
}

/* --- 7. Duration -------------------------------------------------------- */

export function duration(sessions, dayLabel = (id) => id, { count = 12 } = {}) {
  const valid = (s) => {
    const sec = Number(s.durationSeconds);
    return Number.isFinite(sec) && sec >= 15 * 60 && sec <= 4 * 3600;
  };
  const recent = sessions.filter(valid).slice(0, count);
  const medianMin = recent.length ? Math.round(median(recent.map((s) => s.durationSeconds)) / 60) : null;
  const byDay = new Map();
  for (const s of sessions.filter(valid).slice(0, 40)) {
    const list = byDay.get(s.dayId) ?? [];
    list.push(s.durationSeconds / 60);
    byDay.set(s.dayId, list);
  }
  const days = [...byDay.entries()]
    .filter(([, list]) => list.length >= 3)
    .map(([dayId, list]) => ({ dayId, label: dayLabel(dayId), medianMin: Math.round(median(list)) }))
    .sort((a, b) => b.medianMin - a.medianMin);
  return { medianMin, days, series: recent.slice().reverse().map((s) => Math.round(s.durationSeconds / 60)) };
}

/* --- 8. Skipped movements ---------------------------------------------- */

export function skipped(sessions, resolve, { minStreak = 3 } = {}) {
  // sessions newest first; per exercise count the current run of blank entries
  const runs = new Map();
  const closed = new Set();
  for (const session of sessions) {
    for (const entry of session.entries ?? []) {
      const id = entry.exerciseId;
      if (closed.has(id)) continue;
      const blank = completedWorking(entry).length === 0
        && !(entry.warmupSets ?? []).some((s) => s.completed);
      if (blank) runs.set(id, (runs.get(id) ?? 0) + 1);
      else closed.add(id);
    }
  }
  return [...runs.entries()]
    .filter(([id, n]) => n >= minStreak && !resolve(id)?.warmupOnly && resolve(id)?.sets !== 0)
    .map(([id, n]) => ({ exerciseId: id, name: resolve(id)?.name ?? id, streak: n }))
    .sort((a, b) => b.streak - a.streak);
}

/* --- Coach's read ------------------------------------------------------- */

/**
 * Plain-English, ranked actions. Each flag: { tone, icon, title, text }.
 * tone: 'bad' | 'warn' | 'good' | 'info'
 */
export function coachFlags(k) {
  const flags = [];
  const bw = k.bodyweight;

  if (bw && bw.goalKg && bw.direction === 'away') {
    const losing = bw.ratePerWeek < 0;
    flags.push({
      tone: 'bad', icon: 'scale', rank: 1,
      title: losing
        ? `Body weight is falling ${Math.abs(bw.ratePerWeek)} kg/week — goal is ${bw.goalKg} kg`
        : `Body weight is rising ${bw.ratePerWeek} kg/week — goal is ${bw.goalKg} kg`,
      text: losing
        ? `You are ${Math.abs(bw.toGoal)} kg under goal and moving away from it. Gaining muscle in a deficit is slow, and it is the most likely reason pressing has stalled. Add ~300 kcal/day (mostly carbs around training) and aim for +0.25 kg/week.`
        : 'Trim ~200–300 kcal/day so the scale moves toward the goal while strength holds.',
    });
  } else if (bw && bw.direction === 'toward') {
    flags.push({ tone: 'good', icon: 'scale', rank: 6, title: `Body weight is moving toward ${bw.goalKg} kg`, text: `${bw.ratePerWeek > 0 ? '+' : ''}${bw.ratePerWeek} kg/week on the 7-day average. Keep it there.` });
  }
  if (bw && bw.daysSinceWeighIn >= 7) {
    flags.push({ tone: 'warn', icon: 'scale', rank: 4, title: `No weigh-in for ${bw.daysSinceWeighIn} days`, text: 'Weigh in a few mornings a week; the trend line needs it to tell a real change from water.' });
  }

  const strength = k.strength;
  if (strength && strength.lifts.length >= 4) {
    if (strength.medianPct !== null && strength.medianPct <= 0 && strength.down >= strength.up) {
      flags.push({ tone: 'warn', icon: 'chart', rank: 2, title: `Strength is flat (${strength.medianPct >= 0 ? '+' : ''}${strength.medianPct}% median, 4 weeks)`, text: `${strength.down} lifts down, ${strength.up} up. Check recovery, food and sleep before adding volume.` });
    } else if (strength.medianPct > 0) {
      flags.push({ tone: 'good', icon: 'trophy', rank: 7, title: `Getting stronger: +${strength.medianPct}% median e1RM`, text: `${strength.up} of ${strength.lifts.length} comparable lifts up over the last 4 weeks.` });
    }
  }

  for (const lift of k.stalled ?? []) {
    flags.push({ tone: 'warn', icon: 'warning', rank: 3, title: `${lift.name} has stalled`, text: lift.text });
  }

  const low = (k.hardSets ?? []).filter((m) => m.zone === 'low' && m.perWeek < m.range[0] - 1);
  if (low.length) {
    flags.push({ tone: 'info', icon: 'dumbbell', rank: 5, title: `Under-trained: ${low.map((m) => `${m.label} ${m.perWeek}`).join(', ')} sets/wk`, text: `Below the ${low[0].range[0]}–${low[0].range[1]} sets/week range where most growth happens. Add 2–4 sets for these, or stop skipping their accessories.` });
  }
  const high = (k.hardSets ?? []).filter((m) => m.zone === 'high');
  if (high.length) {
    flags.push({ tone: 'info', icon: 'dumbbell', rank: 6, title: `High volume: ${high.map((m) => `${m.label} ${m.perWeek}`).join(', ')} sets/wk`, text: 'Above the usual productive range. Fine if it is progressing; if not, trim sets there first.' });
  }

  const freq = k.frequency;
  if (freq && freq.perWeek < freq.plannedPerWeek - 1) {
    flags.push({ tone: 'warn', icon: 'calendar', rank: 3, title: `${freq.perWeek} sessions/week vs ${freq.plannedPerWeek} planned`, text: 'Missing days costs more than shortening them. On a tight week, run the first 3–4 movements of each day and leave the rest.' });
  }

  const load = k.workload;
  if (load?.acwr && load.acwr > 1.5) {
    flags.push({ tone: 'warn', icon: 'flame', rank: 3, title: `Workload spike (ACWR ${load.acwr})`, text: 'This week is over 1.5× your 4-week average. Injury risk rises with sudden spikes; hold here before adding more.' });
  }

  for (const s of (k.skipped ?? []).slice(0, 2)) {
    flags.push({ tone: 'info', icon: 'close', rank: 5, title: `${s.name} skipped ${s.streak} sessions running`, text: 'If it no longer fits, swap it for something you will do, or drop it so the day is shorter and the plan is honest.' });
  }

  const longDay = k.duration?.days?.[0];
  if (longDay && longDay.medianMin >= 85) {
    flags.push({ tone: 'info', icon: 'timer', rank: 6, title: `${longDay.label} runs ${longDay.medianMin} min`, text: 'Long sessions erode the last movements. Superset the isolation work or move one movement to a shorter day.' });
  }

  const hit = k.targetHit;
  if (hit && hit.considered >= 8 && hit.exceededPct >= 30) {
    flags.push({ tone: 'info', icon: 'info', rank: 6, title: `You beat the target load ${hit.exceededPct}% of the time`, text: 'When you lift well above plan, the app now builds next time on what you did — keep logging honestly and the targets will catch up.' });
  }

  return flags.sort((a, b) => a.rank - b.rank);
}

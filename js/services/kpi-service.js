/**
 * kpi-service.js — Gathers app data for `engine/kpis.js`.
 *
 * Memoised per data version: the Home and Progress pages both ask, and a
 * full pass over the log is not free on a phone.
 */

import { on, EVENTS } from '../core/events.js';
import { today } from '../core/format.js';
import * as programService from './program-service.js';
import * as sessionService from './session-service.js';
import * as bodyService from './body-service.js';
import * as settingsService from './settings-service.js';
import * as analytics from './analytics-service.js';
import {
  frequency, hardSets, strengthTrend, workload, bodyweight, targetHit,
  duration, skipped, coachFlags,
} from '../engine/kpis.js';

let cache = null;
on(EVENTS.DATA_CHANGED, () => { cache = null; });

export function getKpis(endKey = today()) {
  if (cache && cache.endKey === endKey) return cache.value;

  const sessions = sessionService.getCompletedSessions(); // newest first
  const resolve = (id) => programService.getExercise(id);
  const plannedPerWeek = programService.getTrainingDays().length || 5;

  const k = {
    frequency: frequency(sessions, { endKey, plannedPerWeek }),
    hardSets: hardSets(sessions, resolve, { endKey }),
    strength: strengthTrend(sessions, resolve, { endKey }),
    workload: workload(sessions, (s) => sessionService.getSessionVolume(s), { endKey }),
    bodyweight: bodyweight(bodyService.getWeightEntries(), { endKey, goalKg: settingsService.getGoalWeightKg() }),
    targetHit: targetHit(sessions, { endKey }),
    duration: duration(sessions, (id) => programService.getDayById(id)?.label ?? id),
    skipped: skipped(sessions, (id) => {
      const ex = resolve(id);
      return ex ? { ...ex, warmupOnly: programService.isWarmupOnly(ex) } : null;
    }),
    stalled: stalledLifts(),
    records30: safe(() => analytics.getRecentMeaningfulRecords(30, endKey).length, 0),
  };
  k.flags = coachFlags(k);

  cache = { endKey, value: k };
  return k;
}

function stalledLifts() {
  return safe(() => analytics.allInsights()
    .filter((insight) => (insight.status === 'stalled' || insight.status === 'grinding')
      && programService.getExerciseDay(insight.exerciseId)
      && insight.lastDate >= shiftBack(today(), 35))
    .slice(0, 3)
    .map((insight) => ({ exerciseId: insight.exerciseId, name: insight.name, text: insight.statusDetail })), []);
}

function shiftBack(key, days) {
  return new Date(Date.parse(`${key}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
}

function safe(fn, fallback) {
  try { return fn(); } catch (error) { console.warn('[kpi]', error); return fallback; }
}

/**
 * kpi-board.js — The 2.0 KPI tiles and the "Coach's read".
 *
 * Every tile is: what it is, the number, which way it is moving, and one
 * line saying whether that is good — coloured by tone, never by decoration.
 * Sparklines are inline SVG (no Chart.js), so the board costs nothing to
 * draw on Home.
 */

import { el, icon, html } from '../js/core/dom.js';
import { trimNumber, displayWeight, pluralize } from '../js/core/format.js';
import { go } from '../js/core/router.js';

/* --- Sparklines --------------------------------------------------------- */

function sparkLine(values, { ref = null } = {}) {
  const list = values.filter((v) => Number.isFinite(v));
  if (list.length < 2) return null;
  const w = 120; const h = 30; const pad = 2;
  const min = Math.min(...list, ref ?? Infinity);
  const max = Math.max(...list, ref ?? -Infinity);
  const span = max - min || 1;
  const x = (i) => pad + (i * (w - pad * 2)) / (list.length - 1);
  const y = (v) => h - pad - ((v - min) / span) * (h - pad * 2);
  const d = list.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const area = `${d} L${x(list.length - 1).toFixed(1)} ${h} L${x(0).toFixed(1)} ${h} Z`;
  const refLine = ref !== null ? `<line class="ref" x1="0" x2="${w}" y1="${y(ref).toFixed(1)}" y2="${y(ref).toFixed(1)}"/>` : '';
  return html(`<svg class="kpi__spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${refLine}<path class="area" d="${area}"/><path class="line" d="${d}"/></svg>`);
}

function sparkBars(values, { target = null, highlightLast = true } = {}) {
  if (!values.length) return null;
  const w = 120; const h = 30; const gap = 2;
  const max = Math.max(...values, target ?? 0, 1);
  const bw = (w - gap * (values.length - 1)) / values.length;
  const bars = values.map((v, i) => {
    const bh = Math.max(1.5, (v / max) * (h - 2));
    const dim = highlightLast && i === values.length - 1 ? ' class="is-dim"' : '';
    return `<rect${dim} x="${(i * (bw + gap)).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5"/>`;
  }).join('');
  const t = target !== null ? `<line class="ref" x1="0" x2="${w}" y1="${(h - (target / max) * (h - 2)).toFixed(1)}" y2="${(h - (target / max) * (h - 2)).toFixed(1)}"/>` : '';
  return html(`<svg class="kpi__spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${bars}${t}</svg>`);
}

/* --- Tile --------------------------------------------------------------- */

function tile({ label, iconName, value, unit = '', delta = null, deltaDir = 'flat', foot = '', tone = 'info', spark = null, wide = false, onClick = null, ariaLabel = null }) {
  const node = el(onClick ? 'button.kpi' : 'div.kpi', {
    type: onClick ? 'button' : null,
    dataset: { tone },
    class: wide ? 'kpi--wide' : null,
    'aria-label': ariaLabel,
    style: onClick ? { textAlign: 'left', cursor: 'pointer' } : null,
    on: onClick ? { click: onClick } : null,
  }, [
    el('div.kpi__label', {}, [iconName ? icon(iconName, { size: 13 }) : null, el('span', { text: label })]),
    el('div.kpi__value', {}, [
      el('span', { text: value }),
      unit ? el('span.kpi__unit', { text: unit }) : null,
      delta ? el(`span.kpi__delta.kpi__delta--${deltaDir}`, { text: delta, style: { marginLeft: '6px' } }) : null,
    ]),
    spark,
    foot ? el('div.kpi__foot', { text: foot }) : null,
  ]);
  return node;
}

const signed = (n, d = 1) => (n > 0 ? '+' : n < 0 ? '−' : '±') + trimNumber(Math.abs(n), d);

/* --- Individual KPIs ---------------------------------------------------- */

export function strengthTile(k) {
  const s = k.strength;
  if (!s || !s.lifts.length) {
    return tile({ label: 'Strength trend', iconName: 'trend', value: '—', foot: 'Needs two comparable months of a lift', tone: 'info' });
  }
  const tone = s.medianPct >= 1 ? 'good' : s.medianPct <= -1 ? 'bad' : 'warn';
  return tile({
    label: 'Strength · 4 wk', iconName: 'trend',
    value: `${signed(s.medianPct)}`, unit: '%',
    foot: `${s.up} up · ${s.flat} flat · ${s.down} down (median e1RM, like-for-like)`,
    tone,
    onClick: () => go('progress'),
  });
}

export function frequencyTile(k) {
  const f = k.frequency;
  const tone = f.perWeek >= f.plannedPerWeek - 0.5 ? 'good' : f.perWeek >= f.plannedPerWeek - 1.5 ? 'warn' : 'bad';
  return tile({
    label: 'Sessions / week', iconName: 'calendar',
    value: trimNumber(f.perWeek, 1), unit: `/ ${f.plannedPerWeek}`,
    spark: sparkBars(f.series.map((w) => w.count), { target: f.plannedPerWeek }),
    foot: f.streak ? `${pluralize(f.streak, 'week')} on plan in a row` : `This week: ${f.thisWeek} done`,
    tone,
  });
}

export function bodyweightTile(k, units) {
  const b = k.bodyweight;
  if (!b) return tile({ label: 'Body weight', iconName: 'scale', value: '—', foot: 'Log a morning weigh-in', tone: 'info' });
  const tone = b.direction === 'toward' || b.direction === 'at-goal' ? 'good' : b.direction === 'away' ? 'bad' : 'warn';
  const rate = b.ratePerWeek === null ? null : `${signed(displayWeight(b.ratePerWeek, units), 2)}/wk`;
  return tile({
    label: 'Body weight', iconName: 'scale',
    value: trimNumber(displayWeight(b.current, units), 1), unit: units,
    delta: rate, deltaDir: b.ratePerWeek > 0.02 ? 'up' : b.ratePerWeek < -0.02 ? 'down' : 'flat',
    spark: sparkLine(b.series.map((p) => p.kg), { ref: b.goalKg }),
    foot: b.goalKg
      ? `${b.toGoal > 0 ? `${trimNumber(displayWeight(b.toGoal, units), 1)} ${units} to gain` : b.toGoal < 0 ? `${trimNumber(displayWeight(-b.toGoal, units), 1)} ${units} to lose` : 'At goal'} · goal ${trimNumber(displayWeight(b.goalKg, units), 1)}`
      : 'Set a goal in Settings',
    tone,
  });
}

export function workloadTile(k, units) {
  const w = k.workload;
  const tone = !w.acwr ? 'info' : w.acwr > 1.5 ? 'bad' : w.acwr < 0.7 ? 'warn' : 'good';
  const weekly = w.weeklyAvg ?? 0;
  return tile({
    label: 'Weekly tonnage', iconName: 'chart',
    value: weekly >= 10000 ? trimNumber(displayWeight(weekly, units) / 1000, 1) : trimNumber(displayWeight(weekly, units), 0),
    unit: weekly >= 10000 ? `t` : units,
    delta: w.changePct !== null ? `${signed(w.changePct, 0)}%` : null,
    deltaDir: w.changePct > 2 ? 'up' : w.changePct < -2 ? 'down' : 'flat',
    spark: sparkBars(w.series.map((s) => s.kg)),
    foot: w.acwr ? `Load ratio ${w.acwr} (7 d ÷ 28 d avg) · sweet spot 0.8–1.3` : '4-week average of working volume',
    tone,
  });
}

export function targetTile(k) {
  const t = k.targetHit;
  if (!t.considered) return tile({ label: 'Targets hit', iconName: 'check', value: '—', foot: 'No prescriptions to compare yet', tone: 'info' });
  const tone = t.ratePct >= 60 ? 'good' : t.ratePct >= 40 ? 'warn' : 'bad';
  return tile({
    label: 'Targets hit · 4 wk', iconName: 'check',
    value: String(t.ratePct), unit: '%',
    foot: `${t.met} of ${t.considered} exercises met load and reps`,
    tone,
  });
}

export function durationTile(k) {
  const d = k.duration;
  if (!d.medianMin) return tile({ label: 'Session length', iconName: 'timer', value: '—', tone: 'info' });
  const long = d.days[0];
  return tile({
    label: 'Session length', iconName: 'timer',
    value: String(d.medianMin), unit: 'min',
    spark: sparkLine(d.series),
    foot: long ? `Longest: ${long.label} ~${long.medianMin} min` : 'Median of recent sessions',
    tone: d.medianMin > 85 ? 'warn' : 'info',
  });
}

export function recordsTile(k) {
  return tile({
    label: 'Records · 30 d', iconName: 'trophy',
    value: String(k.records30 ?? 0), unit: '',
    foot: 'Heaviest repeated loads and rep bests that mean something',
    tone: k.records30 ? 'good' : 'info',
    onClick: () => go('progress'),
  });
}

/** Weekly hard sets per muscle group, against the 10–20 range. */
export function muscleVolumeTile(k) {
  const rows = k.hardSets;
  const maxScale = Math.max(24, ...rows.map((r) => r.perWeek));
  return el('div.kpi.kpi--wide', { dataset: { tone: rows.some((r) => r.zone === 'low') ? 'warn' : 'good' } }, [
    el('div.kpi__label', {}, [icon('dumbbell', { size: 13 }), el('span', { text: 'Hard sets per muscle · per week (4-wk avg)' })]),
    el('div.muscle-bars', {}, rows.map((r) => el('div.muscle-bar', { dataset: { zone: r.zone } }, [
      el('span.muscle-bar__name', { text: r.label }),
      el('span.muscle-bar__track', {}, [
        el('span.muscle-bar__zone', { style: { left: `${(r.range[0] / maxScale) * 100}%`, width: `${((r.range[1] - r.range[0]) / maxScale) * 100}%` } }),
        el('span.muscle-bar__fill', { style: { width: `${Math.min(100, (r.perWeek / maxScale) * 100)}%` } }),
      ]),
      el('span.muscle-bar__val', { text: trimNumber(r.perWeek, 1) }),
    ]))),
    el('div.kpi-legend', {}, [
      el('span', {}, [el('i', { style: { background: 'color-mix(in srgb, var(--c-success) 30%, transparent)' } }), el('span', { text: 'productive range' })]),
      el('span', {}, [el('i', { style: { background: 'var(--c-warning)' } }), el('span', { text: 'below' })]),
      el('span', {}, [el('i', { style: { background: 'var(--c-danger)' } }), el('span', { text: 'above' })]),
      el('span', { text: 'Primary muscle = 1 set, secondary = ½' }),
    ]),
  ]);
}

/* --- Boards ------------------------------------------------------------- */

export function kpiBoard(k, { units = 'kg', compact = false } = {}) {
  const tiles = compact
    ? [strengthTile(k), frequencyTile(k), bodyweightTile(k, units), targetTile(k)]
    : [strengthTile(k), frequencyTile(k), bodyweightTile(k, units), workloadTile(k, units), targetTile(k), durationTile(k), recordsTile(k)];
  return el('div.kpi-board', {}, [
    ...tiles,
    compact ? null : muscleVolumeTile(k),
  ].filter(Boolean));
}

export function coachRead(flags, { limit = 4 } = {}) {
  const shown = flags.slice(0, limit);
  if (!shown.length) {
    return el('div.coach-read', {}, [
      el('div.coach-flag', { dataset: { tone: 'good' } }, [
        el('span.coach-flag__icon', {}, [icon('check', { size: 16 })]),
        el('div', {}, [el('div.coach-flag__title', { text: 'Nothing needs changing' }), el('div.coach-flag__text', { text: 'Training, recovery and body weight are all on track.' })]),
      ]),
    ]);
  }
  return el('div.coach-read', {}, shown.map((flag) => el('div.coach-flag', { dataset: { tone: flag.tone } }, [
    el('span.coach-flag__icon', {}, [icon(flag.icon ?? 'info', { size: 16 })]),
    el('div', { style: { minWidth: 0 } }, [
      el('div.coach-flag__title', { text: flag.title }),
      el('div.coach-flag__text', { text: flag.text }),
    ]),
  ])));
}

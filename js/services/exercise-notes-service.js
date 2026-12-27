/**
 * exercise-notes-service.js — Pinned, per-exercise setup notes.
 *
 * "Seat on 4, pin at 6, use the left cable stack." The kind of thing you
 * re-discover every week. Unlike a session note it is not about one workout:
 * it is shown on the card every time the exercise comes up until you change
 * or clear it.
 *
 * Stored in the `exerciseNotes` collection as `{ [exerciseId]: { text,
 * updatedAt } }`. The collection defaults to `{}`, so older backups restore
 * without it and nothing needs migrating.
 */

import * as db from './db.js';
import { COLLECTIONS } from './db.js';

function all() {
  try {
    return db.read(COLLECTIONS.EXERCISE_NOTES) ?? {};
  } catch {
    return {};
  }
}

/** The pinned note for an exercise, or null. */
export function getPinnedNote(exerciseId) {
  const note = all()[exerciseId];
  return note?.text ? note : null;
}

/** Set (or, with empty text, clear) the pinned note for an exercise. */
export async function setPinnedNote(exerciseId, text) {
  const clean = String(text ?? '').trim();
  return db.update(COLLECTIONS.EXERCISE_NOTES, (notes) => {
    const next = { ...(notes ?? {}) };
    if (clean) next[exerciseId] = { text: clean, updatedAt: new Date().toISOString() };
    else delete next[exerciseId];
    return next;
  });
}

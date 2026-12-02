// Saved mix recipes (parity W20): the Tune panel's options are saved as a rule (never a song
// list); opening a rule for editing loads it back into the panel. Pure, bun-testable.

import { mixOptions, SOURCE_DOWNLOADED, type MixOptions } from '@/mixes/types';
import type { MixRule } from '@/mixes/rules';

/**
 * Tune options for editing a saved rule. The panel edits one genre, so a multi-genre rule keeps
 * its first genre (the panel shows the rest are not editable there: see `editableHere`).
 */
export function optionsFromRule(rule: MixRule): MixOptions {
  const f = rule.filters;
  return mixOptions({
    mode: rule.mode,
    seedTrackId: rule.seedTrackId,
    genre: f.genres[0],
    language: f.language,
    musicType: f.musicType,
    sourceId: f.source.kind === 'downloaded' ? SOURCE_DOWNLOADED : f.source.sourceId,
    fromYear: f.fromYear,
    toYear: f.toYear,
    limit: rule.limit,
    variety: rule.variety,
    avoidRecent: rule.avoidRecent,
    played: f.played,
    sort: rule.sort,
    order: rule.order,
  });
}

/** False when the rule uses filters the Tune panel cannot show (several genres or decades). */
export function editableHere(rule: MixRule): boolean {
  return rule.filters.genres.length <= 1 && rule.filters.decades.length === 0;
}

export const RULE_NAME_MAX = 60;

/** Trimmed name or an honest validation message. */
export function checkRuleName(name: string, taken: readonly { id: string; name: string }[], editingId?: string | null): { ok: true; name: string } | { ok: false; message: string } {
  const n = name.trim().replace(/\s+/g, ' ');
  if (!n) return { ok: false, message: 'Enter a name for this mix.' };
  if (n.length > RULE_NAME_MAX) return { ok: false, message: `Keep the name under ${RULE_NAME_MAX} characters.` };
  const clash = taken.find((r) => r.id !== editingId && r.name.toLocaleLowerCase() === n.toLocaleLowerCase());
  if (clash) return { ok: false, message: `You already have a saved mix called “${clash.name}”.` };
  return { ok: true, name: n };
}

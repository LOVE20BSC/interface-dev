import type { FeatureProps } from '../feature';
import type { Group } from './read';

export interface Draft {
  mode: 'perMember' | 'paste';
  scores: Record<string, string>;
  paste: string;
}

export function draftKey(ctx: FeatureProps, id: bigint, round: bigint, group: Group) {
  return [
    'love20',
    'verify',
    ctx.client.chain?.id,
    ctx.addresses.GroupActionExecutor,
    ctx.token,
    ctx.memberId,
    ctx.account,
    id,
    round,
    group.id,
    group.verified,
  ].join(':');
}

const drafts = new Map<string, Draft>();
export function loadDraft(key: string) {
  const current = drafts.get(key);
  if (current) return current;
  try {
    const item: Draft | null = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (
      item &&
      (item.mode === 'perMember' || item.mode === 'paste') &&
      typeof item.paste === 'string' &&
      item.scores &&
      typeof item.scores === 'object' &&
      Object.values(item.scores).every((value) => typeof value === 'string')
    )
      return item;
  } catch {
    /* Wallet webviews may disable session storage. */
  }
}
export function saveDraft(key: string, draft?: Draft) {
  const filled = draft && (draft.paste || Object.values(draft.scores).some(Boolean));
  if (filled) drafts.set(key, draft);
  else drafts.delete(key);
  try {
    if (filled) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch {
    /* Keep the in-memory draft while this app is open. */
  }
}

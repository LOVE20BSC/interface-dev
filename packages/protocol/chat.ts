import type { Address } from 'viem';

export type Member = { id: bigint; name: string };
export type Message = {
  groupId: bigint;
  messageId: bigint;
  senderId: bigint;
  senderAddress: Address;
  phase: bigint;
  timestamp: bigint;
  blockNumber: bigint;
  content: string;
  mentionedSenderIds: bigint[];
  mentionAll: boolean;
  quotedMessageId: bigint;
};

export function validPost(content: string, ids: bigint[], maxBytes: bigint, maxMentions: bigint) {
  const bytes = new TextEncoder().encode(content).length;
  return (
    bytes > 0 &&
    bytes <= maxBytes &&
    ids.length <= maxMentions &&
    ids.every((id) => id > 0n) &&
    new Set(ids).size === ids.length
  );
}

// Both mention indexes are newest first. A single post can appear in both.
export function unreadMessages(
  position: bigint,
  count: bigint,
  direct?: Message,
  everyone?: Message,
) {
  const read = position <= count ? position : 0n;
  const personal = direct && direct.messageId > read ? direct : undefined;
  const all = everyone && everyone.messageId > read ? everyone : undefined;
  const latest = personal && (!all || personal.messageId >= all.messageId) ? personal : all;
  return { count: count - read, personal, all, latest };
}

export function banThreshold(
  support: bigint,
  oppose: bigint,
  total: bigint,
  multiplier: bigint,
  ratio: bigint,
  precision: bigint,
) {
  return total > 0n && support > oppose * multiplier && support * precision >= total * ratio;
}

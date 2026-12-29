const zh = {
  member: '合伙人',
  id: '编号',
  name: '名称',
  placeholder: 'NFT 编号',
  byName: '完整名称',
  percent: '分成比例',
  remove: '移除合伙人',
  add: '添加合伙人',
  instructions: '每项行动最多 8 人，分成合计不超过 100%。本轮生效，后续轮次沿用至修改或清空。',
  clear: '提交后将清空该行动的合伙人名单。',
  review: '核对分账',
  confirm: '确认设置',
  confirmClear: '确认清空',
  back: '返回修改',
  close: '关闭',
  lookup: '正在查找…',
  editDone: '分账已更新',
  mintDone: '合伙人激励已铸造',
  hash: '交易哈希',
  messages: {
    invalidId: '请填写有效的 NFT 编号或完整名称。',
    duplicate: '合伙人不能重复，也不能是链群主。',
    percent: '每人比例须大于 0，最多 16 位小数，合计不超过 100%。',
    lookup: '未找到该 NFT',
    unchanged: '请先修改名单或分成比例。',
    tooManyActions: '已有 16 项行动设置分账。请先清空一项名单。',
    cancelled: '已取消签名。',
    pending: '交易正在确认中。请稍后刷新分账。',
    paused: '本地链已暂停，请在阶段控制中恢复出块。',
    changed: '轮次、身份或分账记录已变化。请刷新后核对。',
    failed: '交易没有成功。请核对分账后重试。',
    unverified: '交易已上链，分账结果待核对。请刷新分账。',
    read: '暂时读不到身份信息，请重试。',
  },
};

const en: typeof zh = {
  member: 'Partner',
  id: 'ID',
  name: 'Name',
  placeholder: 'NFT ID',
  byName: 'Full name',
  percent: 'Share',
  remove: 'Remove partner',
  add: 'Add partner',
  instructions:
    'Up to 8 partners per action and 100% in total. Shares apply this round and carry forward until changed or cleared.',
  clear: 'This will clear the partner list for this action.',
  review: 'Review shares',
  confirm: 'Confirm shares',
  confirmClear: 'Clear partners',
  back: 'Back to editing',
  close: 'Close',
  lookup: 'Looking up…',
  editDone: 'Shares updated',
  mintDone: 'Partner reward minted',
  hash: 'Transaction hash',
  messages: {
    invalidId: 'Enter a valid NFT ID or full name.',
    duplicate: 'Each partner must be unique and different from the group owner.',
    percent: 'Use positive percentages with up to 16 decimal places and a total of at most 100%.',
    lookup: 'NFT not found',
    unchanged: 'Change the partner list or shares first.',
    tooManyActions: 'Shares are set for 16 actions. Clear one list first.',
    cancelled: 'Signature cancelled.',
    pending: 'Transaction pending. Refresh shares shortly.',
    paused: 'Local mining is paused. Resume it in phase controls.',
    changed: 'The round, identity or share data changed. Refresh and review.',
    failed: 'Transaction failed. Check shares and retry.',
    unverified: 'Transaction confirmed. Refresh to verify the result.',
    read: 'Couldn’t read the identity. Try again.',
  },
};
export type FlowError = keyof typeof zh.messages;
export const flowCopy = { zh, en };

export function flowError(error: unknown): FlowError {
  return error instanceof Error && Object.hasOwn(zh.messages, error.message)
    ? (error.message as FlowError)
    : 'failed';
}

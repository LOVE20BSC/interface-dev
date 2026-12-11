import type { ExecutorPayloadFieldIssue } from '@/domain/executor-payload';
import { copy } from '@/shared/config/copy-pages';

/**
 * 字段判定 → 一句中文。判定码在 `domain/executor-payload`，文案在 `copy-pages.ts`，
 * 这里只做翻译：创建数据与投票数据两个页面共用同一份，不各写一套。
 */
export function executorPayloadIssueCopy(issue: ExecutorPayloadFieldIssue): string {
  const messages = copy.gov.executorPayload.issues;
  switch (issue) {
    case 'required':
      return messages.required;
    case 'address-invalid':
      return messages.addressInvalid;
    case 'uint256-invalid':
      return messages.uint256Invalid;
    case 'uint256-too-large':
      return messages.uint256TooLarge;
    case 'uint256-list-invalid':
      return messages.uint256ListInvalid;
    case 'bytes-invalid':
      return messages.bytesInvalid;
    case 'percent-invalid':
      return messages.percentInvalid;
    case 'percent-list-invalid':
      return messages.percentListInvalid;
    case 'percent-layer-invalid':
      return messages.percentLayerInvalid;
    case 'percent-layer-order-invalid':
      return messages.percentLayerOrderInvalid;
    case 'multiplier-invalid':
      return messages.multiplierInvalid;
    case 'amount-invalid':
      return messages.amountInvalid;
    case 'decimals-unknown':
      return messages.decimalsUnknown;
    case 'list-length-mismatch':
      return messages.listLengthMismatch;
    case 'invalid':
      return messages.invalid;
  }
}

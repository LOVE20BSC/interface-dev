import { decodeErrorResult, type Abi, type Hex } from 'viem';

// RPC errors from simulation, gas estimation and wallets can wrap the revert data.
export function contractRevert(error: unknown, abi: Abi) {
  let cause = error;
  while (cause && typeof cause === 'object') {
    if ('data' in cause && typeof cause.data === 'string' && cause.data.startsWith('0x')) {
      try {
        const { errorName, args } = decodeErrorResult({ abi, data: cause.data as Hex });
        return { errorName, reason: errorName + '(' + (args ?? []).join(', ') + ')' };
      } catch {
        return { reason: cause.data };
      }
    }
    cause = 'cause' in cause ? cause.cause : undefined;
  }
}

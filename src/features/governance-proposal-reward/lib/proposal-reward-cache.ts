import type { Query, QueryClient } from '@tanstack/react-query';
import type { HexAddress } from '@/config/networks';

export interface ProposalRewardReadScope {
  readonly mintAddress: HexAddress;
  readonly voteAddress: HexAddress;
  readonly tokenAddress: HexAddress;
  readonly round: bigint;
}

interface ReadCall {
  readonly address?: unknown;
  readonly functionName?: unknown;
  readonly args?: unknown;
}

const MINT_READ_FUNCTIONS = new Set(['proposalReward', 'proposalRewardSettlement']);
const VOTE_READ_FUNCTIONS = new Set(['totalVoteAmount', 'voteAmountByProposalId']);

function sameAddress(left: unknown, right: HexAddress): boolean {
  return (
    typeof left === 'string' &&
    left.length === right.length &&
    left.toLowerCase() === right.toLowerCase()
  );
}

function readCallMatches(call: ReadCall, scope: ProposalRewardReadScope): boolean {
  if (typeof call.functionName !== 'string' || !Array.isArray(call.args)) return false;
  const expectedAddress = MINT_READ_FUNCTIONS.has(call.functionName)
    ? scope.mintAddress
    : VOTE_READ_FUNCTIONS.has(call.functionName)
      ? scope.voteAddress
      : undefined;
  if (expectedAddress === undefined || !sameAddress(call.address, expectedAddress)) return false;
  return (
    sameAddress(call.args[0], scope.tokenAddress) &&
    typeof call.args[1] === 'bigint' &&
    call.args[1] === scope.round
  );
}

/**
 * Matches the wagmi query entries whose results can change after a proposal reward is cancelled.
 * Both `useReadContract` keys and each contract inside `useReadContracts` carry their call
 * parameters in the second query-key slot.
 */
export function isProposalRewardReadKey(
  queryKey: readonly unknown[],
  scope: ProposalRewardReadScope,
): boolean {
  const [kind, options] = queryKey;
  if (typeof options !== 'object' || options === null) return false;

  if (kind === 'readContract') {
    return readCallMatches(options as ReadCall, scope);
  }
  if (kind !== 'readContracts') return false;

  const contracts = (options as { readonly contracts?: unknown }).contracts;
  return (
    Array.isArray(contracts) &&
    contracts.some(
      (contract) =>
        typeof contract === 'object' &&
        contract !== null &&
        readCallMatches(contract as ReadCall, scope),
    )
  );
}

/**
 * Invalidate the source token + round from the confirmation receipt, even if the user has
 * already switched to another community. The predicate keeps unrelated communities untouched.
 */
export function invalidateProposalRewardReads(
  queryClient: QueryClient,
  scope: ProposalRewardReadScope,
): Promise<void> {
  const filter = {
    predicate: (query: Query) => isProposalRewardReadKey(query.queryKey, scope),
  };
  return (async () => {
    await queryClient.cancelQueries(filter);
    await queryClient.invalidateQueries(filter);
  })();
}

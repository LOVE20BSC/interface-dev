import { recordedFetch } from './evidence';
import { readFileSync } from 'node:fs';
import { createPublicClient, getAddress, http, parseAbi, type Address } from 'viem';
import { endpoint } from './endpoint';

const { contracts } = JSON.parse(
  readFileSync(new URL('../networks/dev/manifest.json', import.meta.url), 'utf8'),
);
const client = createPublicClient({
  transport: http(endpoint.href, { fetchFn: recordedFetch, retryCount: 0 }),
  cacheTime: 0,
});
const address = (name: string): Address => getAddress(contracts[name].address);
const token = address('LOVE20Token');

export async function at(
  contract: string,
  signature: string,
  args: readonly unknown[],
  blockNumber: bigint,
) {
  return client.readContract({
    address: address(contract),
    functionName: signature.split('(')[0],
    abi: parseAbi(['function ' + signature]),
    args,
    blockNumber,
  });
}
export async function events(
  contract: string,
  signature: string,
  fromBlock: bigint,
  toBlock: bigint,
) {
  const description: string[] = ['event ' + signature];
  const [event] = parseAbi(description);
  if (event.type !== 'event') throw Error('Invalid event declaration');
  return client.getLogs({ address: address(contract), event, fromBlock, toBlock, strict: true });
}

export async function partnerPayout(round: bigint, service: bigint, blockNumber: bigint) {
  const unit = 10n ** 18n;
  const key = [token, round];
  const group = 'GroupActionExecutor';
  const contract = 'GroupServiceExecutor';
  const read = (name: string, method: string, args: unknown[]) =>
    at(name, method + ' view returns (uint256)', args, blockNumber) as Promise<bigint>;
  const [
    mint,
    votes,
    allVotes,
    verifier,
    multiplier,
    power,
    totalPower,
    source,
    groupTotal,
    owner,
    providers,
    partners,
  ] = await Promise.all([
    read('Mint', 'proposalReward(address,uint256)', key),
    read('Vote', 'voteAmountByProposalId(address,uint256,uint256)', [...key, service]),
    read('Vote', 'totalVoteAmount(address,uint256)', key),
    read(contract, 'publicVerifierRatio(address,uint256)', [token, service]),
    read(contract, 'govRatioMultiplier(address,uint256)', [token, service]),
    read('Stake', 'govPower(address,uint256,uint256)', [token, round + 2n, 1n]),
    read('Stake', 'totalGovPower(address,uint256)', [token, round + 2n]),
    read(group, 'generatedActionRewardByGroupId(address,uint256,uint256,uint256)', [
      ...key,
      1n,
      1n,
    ]),
    read(group, 'totalGeneratedActionRewardByGroupId(address,uint256,uint256)', [...key, 1n]),
    read(
      group,
      'providerGeneratedActionRewardByGroupIdByLayer(address,uint256,uint256,uint256,uint256,uint256)',
      [...key, 1n, 1n, 1n, 0n],
    ),
    at(
      contract,
      'providerIncentiveRatios(address,uint256) view returns (uint256[])',
      [token, service],
      blockNumber,
    ) as Promise<bigint[]>,
    at(
      contract,
      'partners(address,uint256,uint256,uint256) view returns (uint256[],uint256[])',
      [...key, 1n, 1n],
      blockNumber,
    ) as Promise<[bigint[], bigint[]]>,
  ]);
  // Independent integer arithmetic for this one-group, one-provider-layer scenario.
  if (providers.length !== 1 || partners[0].indexOf(4n) === -1)
    throw Error('Unexpected partner fixture');
  const reward = (mint * votes) / allVotes;
  const uncapped = (reward * (unit - verifier)) / unit;
  const cap = multiplier
    ? (reward * ((((power * unit) / totalPower) * multiplier) / unit)) / unit
    : uncapped;
  const budget = cap < uncapped ? cap : uncapped;
  const provider = (budget * providers[0]) / unit;
  const pool = ((budget - provider) * source) / groupTotal + (provider * owner) / groupTotal;
  return (pool * partners[1][partners[0].indexOf(4n)]) / unit;
}

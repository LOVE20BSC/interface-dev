import { erc20Abi, parseAbi, type Address } from 'viem';
import { client, addresses } from './deployment';
const powerAbi = parseAbi([
  'function govPower(address,uint256,uint256) view returns (uint256)',
  'function boostPower(address,uint256,uint256) view returns (uint256)',
]);
const services = parseAbi([
  'function votedServiceActionInfosByActionTokenAddress(address,uint256,uint256,uint256,bool) view returns ((address serviceTokenAddress,uint256 serviceActionId,uint256 rewardAmount)[],uint256)',
  'function memberRewardDetail(address,uint256,uint256,uint256) view returns ((uint256 pendingAmount,uint256 mintedAmount,uint8 status),(uint256 pendingAmount,uint256 mintedAmount,uint8 status),(uint256 pendingAmount,uint256 mintedAmount,uint8 status),(uint256 pendingAmount,uint256 mintedAmount,uint8 status),uint256,uint256)',
]);
export async function loadProfile(
  token: Address,
  account: Address,
  id: bigint,
  phase: bigint,
  blockNumber: bigint,
) {
  const stake = {
    abi: powerAbi,
    address: addresses.Stake,
    blockNumber,
    args: [token, phase, id],
  } as const;
  const [balance, decimals, gov, boost] = await Promise.all([
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [account],
      blockNumber,
    }),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals', blockNumber }),
    phase ? client.readContract({ ...stake, functionName: 'govPower' }) : undefined,
    phase ? client.readContract({ ...stake, functionName: 'boostPower' }) : undefined,
  ]);
  return { balance, decimals, gov, boost };
}
export async function partnerTotals(
  actionToken: Address,
  memberId: bigint,
  round: bigint,
  blockNumber: bigint,
) {
  const query = { address: addresses.GroupServiceExecutor, abi: services, blockNumber };
  const totals = new Map<
    Address,
    { symbol: string; decimals: number; pending: bigint; minted: bigint }
  >();
  let offset = 0n;
  while (round > 0n) {
    const [rows, count] = await client.readContract({
      ...query,
      functionName: 'votedServiceActionInfosByActionTokenAddress',
      args: [actionToken, round, offset, 20n, false],
    });
    const receipts = await Promise.all(
      rows.map(async (row) => {
        const token = row.serviceTokenAddress;
        const [, , detail] = await client.readContract({
          ...query,
          functionName: 'memberRewardDetail',
          args: [token, round, row.serviceActionId, memberId],
        });
        return { token, detail };
      }),
    );
    for (const { token, detail } of receipts) {
      if (detail.pendingAmount === 0n && detail.mintedAmount === 0n) continue;
      if (!totals.has(token)) {
        const info = { address: token, abi: erc20Abi, blockNumber };
        const [symbol, decimals] = await Promise.all([
          client.readContract({ ...info, functionName: 'symbol' }),
          client.readContract({ ...info, functionName: 'decimals' }),
        ]);
        totals.set(token, { symbol, decimals, pending: 0n, minted: 0n });
      }
      const total = totals.get(token)!;
      total.pending += detail.pendingAmount;
      total.minted += detail.mintedAmount;
    }
    offset += BigInt(rows.length);
    if (offset >= count) break;
    if (!rows.length) throw Error('pagination');
  }
  return Array.from(totals.entries());
}

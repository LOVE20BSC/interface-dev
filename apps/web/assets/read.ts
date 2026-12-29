import { isAddressEqual, zeroAddress, type Address } from 'viem';
import UniswapV2Factory from '../../../networks/abis/UniswapV2Factory.json';
import Stake from '../../../networks/abis/Stake.json';
import GroupManager from '../../../networks/abis/GroupManager.json';
import { uniqueAddresses } from '../../../packages/chain/community';
import { lpAmounts, position } from '../../../packages/protocol/stake';
import { shareOf } from '../../../packages/protocol/voting';
import { pairInfo, readAsset } from '../actions/read';
import type { FeatureProps } from '../feature';
import { reader, readList, readParticipation } from '../overview/read';

export interface WalletAsset {
  address: Address;
  symbol: string;
  decimals: number;
  balance: bigint;
  native?: boolean;
  lp?: boolean;
}

export async function walletAssets(ctx: FeatureProps, includeLp = false): Promise<WalletAsset[]> {
  const { account, addresses, blockNumber, client, token } = ctx;
  const read = reader(ctx, { UniswapV2Factory });
  const currency = client.chain?.nativeCurrency;
  if (!currency) throw Error('binding');
  const [parent, nativeBalance] = await Promise.all([
    read<Address>('LOVE20Token', 'PARENT_TOKEN_ADDRESS', [], token),
    account ? client.getBalance({ address: account, blockNumber }) : 0n,
  ]);
  const tokens = uniqueAddresses([token, parent, addresses.WETH9, addresses.USDT]);
  async function balanceOf(address: Address) {
    return account ? read<bigint>('LOVE20Token', 'balanceOf', [account], address) : 0n;
  }
  const [assets, pairs] = await Promise.all([
    Promise.all(
      tokens.map(async (address) => {
        const [metadata, balance] = await Promise.all([
          readAsset(ctx, address),
          balanceOf(address),
        ]);
        return { ...metadata, balance };
      }),
    ),
    includeLp
      ? Promise.all(
          tokens
            .slice(1)
            .map((other) => read<Address>('UniswapV2Factory', 'getPair', [token, other])),
        )
      : [],
  ]);
  const poolTokens = await Promise.all(
    pairs.map(async (address, index) => {
      if (address === zeroAddress) return;
      const [decimals, balance] = await Promise.all([
        read<number>('LOVE20Token', 'decimals', [], address),
        balanceOf(address),
      ]);
      const symbol = `${assets[0].symbol}/${assets[index + 1].symbol} LP`;
      return { address, decimals, balance, symbol, lp: true };
    }),
  );
  return [
    ...assets,
    {
      address: zeroAddress,
      symbol: currency.symbol,
      decimals: currency.decimals,
      balance: nativeBalance,
      native: true,
    },
    ...poolTokens.filter((asset) => asset !== undefined),
  ];
}

export async function portfolio(ctx: FeatureProps) {
  const assets = await walletAssets(ctx, true);
  const pools = await Promise.all(
    assets
      .filter((asset) => asset.lp)
      .map(async (asset) => {
        const pair = await pairInfo(ctx, asset.address);
        const first = isAddressEqual(pair.first.address, ctx.token);
        const other = first ? pair.second : pair.first;
        if (
          pair.reserve === undefined ||
          !assets.some((item) => isAddressEqual(item.address, other.address))
        )
          throw Error('binding');
        const amounts = lpAmounts(
          {
            token: pair.reserve,
            parent: first ? pair.reserve1 : pair.reserve0,
            supply: pair.supply,
          },
          asset.balance,
        );
        return { asset, other, share: shareOf(asset.balance, pair.supply), ...amounts };
      }),
  );
  return { assets: assets.filter((asset) => !asset.lp), pools };
}

export async function stakes(ctx: FeatureProps) {
  const { token, memberId, phase } = ctx;
  const read = reader(ctx, { Stake, GroupManager });
  const [values, activation, joinRound, parent, asset] = await Promise.all([
    read<bigint[]>('Stake', 'memberStake', [token, memberId]),
    read<bigint>('GroupManager', 'activationStakeByGroupId', [token, memberId]),
    phase > 1n ? read<bigint>('GroupActionExecutor', 'currentJoinRound') : 0n,
    read<Address>('LOVE20Token', 'PARENT_TOKEN_ADDRESS', [], token),
    readAsset(ctx, token),
  ]);
  const [verifier, parentAsset] = await Promise.all([
    joinRound
      ? read<bigint>('GroupActionExecutor', 'totalVerifierStakeByRoundByVerifierId', [
          token,
          joinRound,
          memberId,
        ])
      : undefined,
    readAsset(ctx, parent),
  ]);
  const stake = position(values);
  const unlock = stake.requested ? stake.requested + stake.period + 1n : undefined;
  return { ...stake, activation, verifier, joinRound, parentAsset, asset, unlock };
}

export async function participations(ctx: FeatureProps) {
  const { rows, joinRound } = await readList(ctx, 'joined');
  return Promise.all(
    rows.map(async (row) => {
      const joined = await readParticipation(ctx, row, joinRound, false);
      const { id } = row.head;
      return {
        ...joined,
        id,
        title: row.body.title,
        own: joined.group?.ownAmount ?? joined.total,
        trial: joined.group?.providerAmount ?? 0n,
      };
    }),
  );
}

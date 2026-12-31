import { isAddressEqual, zeroAddress, type Address } from 'viem';
import { ensureAllowance } from '../../../packages/chain/allowance';
import type { FeatureProps } from '../feature';
import { ApprovalPreview } from '../ui/ApprovalPreview';
import { NumberValue } from '../ui/NumberValue';
import { Load } from '../ui/Shared';
import { copy } from './copy';
import { managedId, reader, useChatQuery, type Manager, type Room, type ChatInfo } from './read';
import { request, useTransaction } from './transactions';
import { RoomTitle } from './Alerts';

async function activationCost(ctx: FeatureProps, manager: Manager) {
  const read = reader(ctx);
  const [token, max, chat, nft, ban] = await Promise.all([
    read<Address>('MemberNFT', 'LOVE20_TOKEN_ADDRESS'),
    read<bigint>('MemberNFT', 'MAX_NAME_LENGTH'),
    read<Address>(manager, 'GROUP_CHAT_ADDRESS'),
    read<Address>(manager, 'GROUP_ADDRESS'),
    read<Address>(manager, 'BAN_SOURCE_ADDRESS'),
  ]);
  if (
    !isAddressEqual(token, ctx.addresses.LOVE20Token) ||
    !isAddressEqual(chat, ctx.addresses.GroupChat) ||
    !isAddressEqual(nft, ctx.addresses.MemberNFT) ||
    !isAddressEqual(ban, ctx.addresses.GovVotedBanSource)
  )
    throw Error('changed');
  // Managers mint a full-length ASCII name. The mint fee depends only on byte length and supply.
  const [cost, symbol, decimals, balance, allowance] = await Promise.all([
    read<bigint>('MemberNFT', 'calculateMintCost', ['a'.repeat(Number(max))]),
    read<string>('LOVE20Token', 'symbol'),
    read<number>('LOVE20Token', 'decimals'),
    read<bigint>('LOVE20Token', 'balanceOf', [ctx.account]),
    read<bigint>('LOVE20Token', 'allowance', [ctx.account, ctx.addresses[manager]]),
  ]);
  return { cost, token, symbol, decimals, balance, allowance };
}
export function Activation({ ctx, room }: { ctx: FeatureProps; room: Room }) {
  const { manager, action, id } = room;
  const t = copy[ctx.lang];
  const tx = useTransaction(ctx);
  const query = useChatQuery(
    ctx,
    ['fee', manager],
    () => activationCost(ctx, manager!),
    !!manager && !!ctx.account,
  );
  const data = query.data;
  if (!ctx.account || (!ctx.memberId && !manager))
    return (
      <button className="cta" onClick={ctx.pick}>
        {t.select}
      </button>
    );
  if (manager && !data)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const needsApproval = data && data.cost > data.allowance;
  async function activate() {
    await tx.send(
      async () => {
        if (!manager) {
          if (id !== ctx.memberId) throw Error('changed');
          return ctx.send(
            request(ctx, 'GroupChat', 'activateChat', [
              id,
              zeroAddress,
              ctx.addresses.AdminBanSource,
              zeroAddress,
              zeroAddress,
            ]),
          );
        }
        if (!data) throw Error('changed');
        async function check(latest: FeatureProps) {
          const [assigned, fee] = await Promise.all([
            managedId(latest, manager!, action),
            activationCost(latest, manager!),
          ]);
          if (assigned || fee.cost !== data!.cost || fee.balance < fee.cost) throw Error('changed');
        }
        try {
          await ensureAllowance(
            ctx,
            data.token,
            ctx.addresses[manager],
            data.cost,
            data.allowance,
            async () =>
              check({ ...ctx, blockNumber: await ctx.client.getBlockNumber({ cacheTime: 0 }) }),
          );
        } finally {
          if (needsApproval) await ctx.refresh();
        }
        return ctx.send(
          request(ctx, manager, 'activate', action ? [ctx.token, action] : [ctx.token], check),
        );
      },
      async (latest) => {
        const groupId = manager ? await managedId(latest, manager, action) : id;
        const info = await reader(latest)<ChatInfo>('GroupChat', 'chatInfo', [groupId]);
        if (!info.activated || !groupId) throw Error('unverified');
        location.hash = '/chats?id=' + groupId;
      },
    );
  }
  return (
    <div className="chat-section">
      <RoomTitle room={room} />
      {data ? (
        <div className="card data-card">
          <div>
            <span>{t.cost}</span>
            <b>
              <NumberValue
                value={data.cost}
                decimals={data.decimals}
                lang={ctx.lang}
                symbol={data.symbol}
              />
            </b>
          </div>
          <div>
            <span>{t.balance}</span>
            <b>
              <NumberValue
                value={data.balance}
                decimals={data.decimals}
                lang={ctx.lang}
                symbol={data.symbol}
              />
            </b>
          </div>
        </div>
      ) : (
        <p>
          {t.everyoneScope} · {t.adminSource}
        </p>
      )}
      {manager && data && (
        <ApprovalPreview
          ctx={ctx}
          contract={manager}
          asset={{ address: data.token, symbol: data.symbol, decimals: data.decimals }}
          amount={data.cost}
          allowance={data.allowance}
        />
      )}
      {tx.status}
      <button
        className="cta"
        data-testid="chat-activate"
        disabled={tx.busy || (!!data && data.balance < data.cost)}
        onClick={activate}
      >
        {data && data.balance < data.cost
          ? t.notEnough
          : needsApproval
            ? t.approve
            : t.activateChat}
      </button>
    </div>
  );
}

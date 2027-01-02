import { useRef, useState } from 'react';
import { encodeFunctionData, isAddressEqual, parseEventLogs, type Abi, type Hex } from 'viem';
import GroupActionExecutor from '../../../networks/abis/GroupActionExecutor.json';
import { ensureAllowance } from '../../../packages/chain/allowance';
import { byteLength } from '../../../packages/protocol/voteProposal';
import { useSnapshot } from '../actions/shared';
import type { FeatureProps } from '../feature';
import { ApprovalPreview } from '../ui/ApprovalPreview';
import { NumberValue, VoteValue } from '../ui/NumberValue';
import { AddressCopy, Load } from '../ui/Shared';
import { copy } from './copy';
import { reader } from './read';
import { Fact } from './Shared';
import { revertReason } from './transactions';

const methods = {
  join: ['joinVerifierCandidate', 'VerifierCandidateJoined'],
  update: ['updateVerifierCandidateNextRound', 'VerifierCandidateDescriptionUpdated'],
  exit: ['exitVerifierCandidate', 'VerifierCandidateExited'],
  withdraw: ['withdrawVerifierStake', 'VerifierStakeWithdrawn'],
  resume: ['resumeVerifierCandidate', 'VerifierCandidateResumed'],
} as const;
type Action = keyof typeof methods;
const messages = {
  zh: {
    join: '报名参选',
    update: '修改下轮参选说明',
    exit: '退出参选',
    withdraw: '结清质押',
    resume: '恢复参选',
    intro: '参选说明',
    refund: '可退回',
    burn: '将销毁',
    wait: '待完成验证',
    leading: '当前领先，投票结束后可再查',
    balance: '钱包余额',
    insufficient: '社区代币余额不足',
    done: '已确认',
    manage: '管理参选资格',
    next: '下轮参选说明',
    penalty: '失职轮次',
    resumeNote: '沿用本轮参选说明和已获指定票，重新质押后继续接票。',
    exitNote: '退出后停止接票，已获指定票和验证职责保留。结清后可重新参选。',
  },
  en: {
    join: 'Run for verifier',
    update: 'Update next round’s statement',
    exit: 'Withdraw candidacy',
    withdraw: 'Settle stake',
    resume: 'Resume candidacy',
    intro: 'Candidate statement',
    refund: 'Refund',
    burn: 'To burn',
    wait: 'Pending duties',
    leading: 'Currently leading. Check after voting ends.',
    balance: 'Wallet balance',
    insufficient: 'Insufficient community tokens',
    done: 'Confirmed',
    manage: 'Manage candidacy',
    next: 'Statement for next round',
    penalty: 'Missed duties',
    resumeNote:
      'Stake again to accept new votes. Your statement and votes carry over for this round.',
    exitNote:
      'Withdrawal closes voting for you. Votes and duties carry over. You can run again after settlement.',
  },
};
interface Status {
  canWithdraw: boolean;
  blocker: number;
  stakeStartRound: bigint;
  pendingRounds: bigint[];
  failedRounds: bigint[];
  punishmentAmount: bigint;
  refundAmount: bigint;
}
async function registration(ctx: FeatureProps, id: bigint) {
  const read = reader(ctx);
  const key = [ctx.token, id, ctx.memberId];
  const [
    round,
    status,
    required,
    balance,
    decimals,
    allowance,
    [listed, description],
    [, next],
    [amount],
  ] = await Promise.all([
    read<bigint>('Vote', 'currentRound'),
    read<Status>('GroupActionExecutor', 'verifierStakeWithdrawalStatus', key),
    read<bigint>('GroupActionExecutor', 'requiredVerifierStake', [ctx.token, id]),
    read<bigint>('LOVE20Token', 'balanceOf', [ctx.account], ctx.token),
    read<number>('LOVE20Token', 'decimals', [], ctx.token),
    read<bigint>(
      'LOVE20Token',
      'allowance',
      [ctx.account, ctx.addresses.GroupActionExecutor],
      ctx.token,
    ),
    read<[boolean, string]>('GroupActionExecutor', 'verifierCandidateByRound', [
      ctx.token,
      ctx.phase,
      id,
      ctx.memberId,
    ]),
    read<[boolean, string]>('GroupActionExecutor', 'verifierCandidateByRound', [
      ctx.token,
      ctx.phase + 1n,
      id,
      ctx.memberId,
    ]),
    read<bigint[]>('GroupActionExecutor', 'voteAmountsByVerifierIds', [
      ctx.token,
      ctx.phase,
      id,
      [ctx.memberId],
    ]),
  ]);
  const action: Action = listed
    ? 'exit'
    : status.stakeStartRound
      ? 'withdraw'
      : amount
        ? 'resume'
        : 'join';
  return {
    round,
    status,
    required,
    balance,
    decimals,
    allowance,
    listed,
    description,
    next,
    amount,
    action,
  };
}

export function Registration({ ctx, id }: { ctx: FeatureProps; id: bigint }) {
  const t = copy[ctx.lang];
  const m = messages[ctx.lang];
  const [input, setInput] = useState<string>();
  const [state, setState] = useState<{
    busy?: boolean;
    hash?: Hex;
    error?: string;
    success?: Action;
  }>({});
  const busy = useRef(false);
  const query = useSnapshot(
    ctx,
    ['gov-registration', id],
    () => registration(ctx, id),
    !!ctx.memberId && !!ctx.account,
  );
  if (!ctx.memberId || !ctx.account) return <button onClick={ctx.pick}>{t.choose}</button>;
  const current = query.data;
  if (!current)
    return <Load lang={ctx.lang} retry={query.isError ? () => void query.refetch() : undefined} />;
  const { action, status, required, balance, decimals, allowance, listed, next } = current;
  const statement = input ?? (listed ? next : '');
  const depositing = action === 'join' || action === 'resume';
  const canUpdate = listed && !status.failedRounds.length;
  const size = byteLength(statement);
  const allowed = depositing
    ? balance >= required && (action !== 'join' || size <= 1024)
    : action === 'exit' || status.canWithdraw;
  async function submit(method: Action) {
    if (busy.current || !current) return;
    busy.current = true;
    setState({ busy: true });
    let hash: Hex | undefined;
    try {
      const { token, phase, memberId, addresses, client } = ctx;
      const address = addresses.GroupActionExecutor;
      const [functionName, eventName] = methods[method];
      const withText = method === 'join' || method === 'update';
      const args = [token, id, memberId, ...(withText ? [statement] : [])];
      const abi = GroupActionExecutor as Abi;
      const data = encodeFunctionData({ abi, functionName, args });
      const recheck = async () => {
        const latest = await registration(
          { ...ctx, blockNumber: await client.getBlockNumber({ cacheTime: 0 }) },
          id,
        );
        if (latest.round !== phase) throw Error('roundChanged');
        if (
          latest.action !== action ||
          latest.required !== required ||
          (depositing && latest.balance < required) ||
          (method === 'update' && (latest.next !== next || latest.status.failedRounds.length)) ||
          (method === 'resume' && latest.description !== current.description) ||
          (method === 'withdraw' &&
            (!latest.status.canWithdraw ||
              status.refundAmount !== latest.status.refundAmount ||
              status.punishmentAmount !== latest.status.punishmentAmount ||
              status.stakeStartRound !== latest.status.stakeStartRound))
        )
          throw Error('changed');
      };
      if (depositing) await ensureAllowance(ctx, token, address, required, allowance, recheck);
      hash = await ctx.send({
        address,
        data,
        memberId,
        async check(call) {
          if (
            !isAddressEqual(call.address, address) ||
            call.data !== data ||
            call.memberId !== memberId ||
            call.value
          )
            throw Error('changed');
          await recheck();
        },
      });
      const receipt = await client.getTransactionReceipt({ hash });
      const logs = receipt.logs.filter((log) => isAddressEqual(log.address, address));
      const ok = parseEventLogs({ abi, logs, eventName }).some((event) => {
        const a = event.args as Record<string, unknown>;
        return (
          isAddressEqual(a.tokenAddress as Hex, token) &&
          a.actionId === id &&
          a.verifierId === memberId &&
          (method === 'update' ? a.effectiveRound === phase + 1n : a.round === phase) &&
          (!withText || a.description === statement) &&
          (method !== 'withdraw' ||
            (a.refundedAmount === status.refundAmount &&
              a.burnedAmount === status.punishmentAmount &&
              a.stakeStartRound === status.stakeStartRound))
        );
      });
      if (!ok) throw Error('unverified');
      if (depositing && required > 0n) {
        const stakes = parseEventLogs({ abi, logs, eventName: 'VerifierStakeDeposited' });
        const deposited = stakes.some((event) => {
          const args = event.args as Record<string, unknown>;
          return (
            isAddressEqual(args.tokenAddress as Hex, token) &&
            args.actionId === id &&
            args.verifierId === memberId &&
            args.round === phase &&
            args.amount === required
          );
        });
        if (!deposited) throw Error('unverified');
      }
      setState({ success: method, hash });
      setInput(undefined);
    } catch (error) {
      const key = error instanceof Error ? error.message : '';
      const label = t[key as keyof typeof t];
      setState({
        hash,
        error: hash
          ? t.unverified
          : typeof label === 'string'
            ? label
            : [t.failedTx, revertReason(error)].filter(Boolean).join(' '),
      });
    } finally {
      await ctx.refresh().catch(() => setState((prev) => ({ ...prev, error: t.readFailed })));
      busy.current = false;
    }
  }
  return (
    <section className="gov-card" data-testid={'gov-registration-' + id}>
      <h3>
        {listed || status.stakeStartRound ? m.manage : m[action]} · #{String(ctx.memberId)}
      </h3>
      <Fact label={t.deposit}>
        <NumberValue value={required} decimals={decimals} lang={ctx.lang} symbol={ctx.symbol} />
      </Fact>
      {depositing && (
        <>
          <Fact label={m.balance}>
            <NumberValue value={balance} decimals={decimals} lang={ctx.lang} symbol={ctx.symbol} />
          </Fact>
          {balance < required && <p role="alert">{m.insufficient}</p>}
        </>
      )}
      {action === 'withdraw' && (
        <>
          <Fact label={m.refund}>
            <NumberValue value={status.refundAmount} lang={ctx.lang} symbol={ctx.symbol} />
          </Fact>
          <Fact label={m.burn}>
            <NumberValue value={status.punishmentAmount} lang={ctx.lang} symbol={ctx.symbol} />
          </Fact>
          {status.blocker === 3 && <p>{m.leading}</p>}
          {!!status.pendingRounds.length && (
            <Fact label={m.wait}>{status.pendingRounds.map(t.round).join(', ')}</Fact>
          )}
          {!!status.failedRounds.length && (
            <Fact label={m.penalty}>{status.failedRounds.map(t.round).join(', ')}</Fact>
          )}
        </>
      )}
      {action === 'resume' && (
        <>
          <p className="gov-dim">{m.resumeNote}</p>
          <Fact label={m.intro}>{current.description || '—'}</Fact>
          <Fact label={t.comparison}>
            <VoteValue value={current.amount} lang={ctx.lang} />
          </Fact>
        </>
      )}
      {(action === 'join' || canUpdate) && (
        <label>
          {listed ? m.next : m.intro}
          <textarea
            data-testid={'gov-statement-' + id}
            value={statement}
            onChange={(e) => setInput(e.target.value)}
          />
          <small>
            {size}/1024 {t.bytes}
          </small>
        </label>
      )}
      {canUpdate && (
        <button
          disabled={state.busy || size > 1024 || statement === next}
          data-testid={'gov-update-' + id}
          onClick={() => void submit('update')}
        >
          {m.update}
        </button>
      )}
      {listed && <p className="gov-dim">{m.exitNote}</p>}
      {depositing && (
        <ApprovalPreview
          ctx={ctx}
          contract="GroupActionExecutor"
          asset={{ address: ctx.token, symbol: ctx.symbol, decimals }}
          amount={required}
          allowance={allowance}
        />
      )}
      <button
        className={listed ? 'gov-outline' : 'gov-action'}
        data-testid={'gov-' + action + '-' + id}
        disabled={!allowed || state.busy}
        onClick={() => void submit(action)}
      >
        {m[action]}
      </button>
      {state.busy && <p role="status">{t.pendingTx}</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.success && (
        <p className="ov-positive" data-testid="gov-registration-success" role="status">
          {m[state.success]} · {m.done}
        </p>
      )}
      {state.hash && <AddressCopy value={state.hash} lang={ctx.lang} />}
    </section>
  );
}

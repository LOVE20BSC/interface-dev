import { CheckCircle2, CircleAlert } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { copy, type Language } from './copy';
import { decimal, money, percent } from './format';
import { readContributions, type ChainContext, type readProof, type readService } from './read';

function Line({ label, children, total }: { label: string; children: ReactNode; total?: boolean }) {
  return (
    <div className={total ? 'ps-line ps-total' : 'ps-line'}>
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

interface ProofProps {
  ctx: ChainContext & { lang: Language };
  groupId: bigint;
  round: bigint;
  data: Awaited<ReturnType<typeof readProof>>;
  currency: Awaited<ReturnType<typeof readService>>;
  amount: bigint;
  waiting: boolean;
}

export default function Proof({
  ctx,
  groupId,
  round,
  data,
  currency,
  amount,
  waiting,
}: ProofProps) {
  const { lang, blockNumber } = ctx;
  const t = copy[lang];
  const { source, inputs, result, verified } = data;
  const [expanded, setExpanded] = useState(false);
  const contributions = useQuery({
    queryKey: [
      'partner',
      ctx.client.uid,
      ctx.addresses.GroupActionExecutor,
      ctx.token,
      String(blockNumber),
      'contributions',
      String(round),
      String(groupId),
    ],
    queryFn: ({ signal }) => readContributions(ctx, round, groupId, signal),
    enabled: expanded && !waiting,
    staleTime: Infinity,
  });
  const totalsMatch =
    contributions.data?.totalWeight === inputs.totalWeight &&
    contributions.data.groupWeight === inputs.groupWeight;
  const serviceAmount = (value: bigint) => money(value, currency);
  const actionAmount = (value: bigint) => money(value, source);
  const match = data.matched && result.amount === amount;
  const difference = result.amount > amount ? result.amount - amount : amount - result.amount;
  const belowThreshold = inputs.votes < result.minVotes;
  return (
    <div className="ps-proof" data-testid="partner-proof">
      {waiting ? (
        <p className="ps-note">{t.waitingNote}</p>
      ) : (
        <>
          <div className={match ? 'ps-match' : 'ps-mismatch'} data-testid="partner-proof-match">
            {match ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}
            {match ? t.match : t.mismatch}
          </div>
          <Line label={t.myReward} total>
            <span data-testid="partner-proof-amount">{serviceAmount(result.amount)}</span>
          </Line>
          <Line label={t.chainReward}>{serviceAmount(amount)}</Line>
          {!match && <Line label={t.discrepancy}>{serviceAmount(difference)}</Line>}
        </>
      )}
      <p>{t.rounding}</p>
      <section>
        <h5>{t.proposal}</h5>
        <Line label={t.proposalToken}>{currency.symbol}</Line>
        <Line label={t.pool}>{serviceAmount(inputs.proposalPool)}</Line>
        <Line label={t.votes}>{decimal(inputs.votes, 18)}</Line>
        <Line label={t.totalVotes}>{decimal(inputs.totalVotes, 18)}</Line>
        <Line label={t.minVotes}>
          {decimal(result.minVotes, 18)} · {percent(inputs.voteThreshold)}
        </Line>
        <p>{inputs.cancelled ? t.cancelled : belowThreshold ? t.belowThreshold : t.proposalRule}</p>
        <Line label={t.proposal} total>
          {serviceAmount(result.serviceReward)}
        </Line>
      </section>
      <section>
        <h5>{t.action}</h5>
        <Line label={t.sourceToken}>{source.symbol}</Line>
        {!verified && <p>{waiting ? t.unverified : t.notVerified}</p>}
        {verified && (
          <>
            <Line label={t.actionReward}>{actionAmount(inputs.actionReward)}</Line>
            {inputs.actionReward > 0n && (
              <>
                <Line label={t.groupScore}>{decimal(inputs.groupScore)}</Line>
                <Line label={t.totalScore}>{decimal(inputs.totalScore)}</Line>
                <p>{t.actionRule}</p>
              </>
            )}
            <Line label={t.action} total>
              {actionAmount(result.actionWeight)}
            </Line>
          </>
        )}
      </section>
      {!waiting && (
        <>
          <section>
            <h5>{t.budget}</h5>
            <Line label={t.totalWeight}>
              <span data-testid="partner-total-weight">{actionAmount(inputs.totalWeight)}</span>
            </Line>
            <Line label={t.groupWeight}>
              <span data-testid="partner-group-weight">{actionAmount(inputs.groupWeight)}</span>
            </Line>
            {inputs.totalWeight > 0n && (
              <details
                className="ps-contributions"
                onToggle={(event) => setExpanded(event.currentTarget.open)}
              >
                <summary data-testid="partner-contributions">{t.contributions}</summary>
                {contributions.isError ? (
                  <div className="ps-error" role="alert">
                    {t.readError}
                    <button type="button" onClick={() => void contributions.refetch()}>
                      {t.retry}
                    </button>
                  </div>
                ) : contributions.data ? (
                  <>
                    {contributions.data.rows.map((row) => (
                      <div
                        key={String(row.actionId)}
                        data-testid={'partner-contribution-' + row.actionId}
                      >
                        <strong>
                          {row.title} #{String(row.actionId)}
                        </strong>
                        <Line label={t.actionReward}>{actionAmount(row.reward)}</Line>
                        <Line label={t.action}>{actionAmount(row.groupReward)}</Line>
                      </div>
                    ))}
                    <div
                      className={totalsMatch ? 'ps-match' : 'ps-mismatch'}
                      data-testid="partner-contributions-match"
                    >
                      {totalsMatch ? t.totalsMatch : t.totalsMismatch}
                    </div>
                  </>
                ) : (
                  <p role="status">{t.loading}</p>
                )}
              </details>
            )}
            <Line label={t.verifier}>{percent(inputs.verifierRatio)}</Line>
            <p>{t.beforeCapRule}</p>
            <Line label={t.beforeCap}>{serviceAmount(result.beforeCap)}</Line>
            {result.cap === null ? (
              <Line label={t.cap}>{t.noCap}</Line>
            ) : (
              <>
                <Line label={t.govPower}>{decimal(inputs.govPower, 18)}</Line>
                <Line label={t.totalGovPower}>{decimal(inputs.totalGovPower, 18)}</Line>
                <Line label={t.govRatio}>{percent(result.govRatio)}</Line>
                <Line label={t.multiplier}>{decimal(inputs.multiplier, 18)} ×</Line>
                <Line label={t.capRatio}>{percent(result.capRatio)}</Line>
                <Line label={t.cap}>{serviceAmount(result.cap)}</Line>
                <Line label={t.burn}>{serviceAmount(result.beforeCap - result.budget)}</Line>
                <p>{t.capRule}</p>
              </>
            )}
            <Line label={t.budget} total>
              {serviceAmount(result.budget)}
            </Line>
          </section>
          {result.layers.length > 0 && (
            <section>
              <h5>{t.providers}</h5>
              <p>{t.layerRule}</p>
              {result.layers.map((layer, index) => (
                <div key={index} className="ps-layer">
                  <Line label={t.layer(index + 1)}>{percent(layer.ratio)}</Line>
                  <Line label={t.layerBudget}>{serviceAmount(layer.budget)}</Line>
                  {inputs.actionReward > 0n && (
                    <Line label={t.layerScore}>{decimal(layer.score)}</Line>
                  )}
                  <Line label={t.contribution}>{actionAmount(layer.contribution)}</Line>
                  <Line label={t.layerShare} total>
                    {serviceAmount(layer.share)}
                  </Line>
                </div>
              ))}
            </section>
          )}
          <section>
            <h5>{t.sourceBase}</h5>
            <Line label={t.remaining}>{serviceAmount(result.remaining)}</Line>
            <Line label={t.sourceShare}>{serviceAmount(result.sourceShare)}</Line>
            <Line label={t.ownerLayers}>{serviceAmount(result.base - result.sourceShare)}</Line>
            <p>{t.sourceRule}</p>
            <Line label={t.sourceBase} total>
              {serviceAmount(result.base)}
            </Line>
          </section>
          <p>
            {decimal(result.base, currency.decimals)} × {percent(inputs.partnerRatio)} ={' '}
            {serviceAmount(result.amount)}
          </p>
        </>
      )}
      <Line label={t.block}>#{blockNumber.toString()}</Line>
    </div>
  );
}

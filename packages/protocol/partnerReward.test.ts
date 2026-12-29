import { describe, expect, it } from 'vitest';
import { calculateReward, type RewardInputs } from './partnerReward';

const unit = 10n ** 18n;
const percent = unit / 100n;
const example: RewardInputs = {
  proposalPool: 400n * unit,
  votes: 50n,
  totalVotes: 100n,
  voteThreshold: percent,
  cancelled: false,
  verifierRatio: 30n * percent,
  multiplier: 2n * unit,
  govPower: 25n,
  totalGovPower: 100n,
  totalWeight: 100n,
  groupWeight: 100n,
  actionReward: 100n,
  totalScore: 100n,
  groupScore: 100n,
  layers: [{ ratio: 20n * percent, score: 70n }],
  partnerRatio: 50n * percent,
};

describe('group service partner reward', () => {
  it('reproduces the public 200-token illustration including the governance cap', () => {
    expect(calculateReward(example)).toMatchObject({
      serviceReward: 200n * unit,
      beforeCap: 140n * unit,
      cap: 100n * unit,
      budget: 100n * unit,
      remaining: 80n * unit,
      layers: [{ budget: 20n * unit, contribution: 70n, share: 14n * unit }],
      base: 94n * unit,
      amount: 47n * unit,
    });
  });

  it('rounds down each source, layer and share independently in the service currency', () => {
    const result = calculateReward({
      ...example,
      proposalPool: 202n,
      multiplier: 0n,
      verifierRatio: 10n * percent,
      totalWeight: 19n,
      groupWeight: 13n,
      actionReward: 13n,
      totalScore: 7n,
      groupScore: 5n,
      layers: [
        { ratio: 33n * percent, score: 3n },
        { ratio: 0n, score: 5n },
        { ratio: 33n * percent, score: 4n },
      ],
      partnerRatio: (375n * percent) / 10n,
    });
    // floor(101 × 90% × 13 / 19) = 62. Budgets 20, 0, 20 leave 22.
    // floor(22 × 9 / 13) + floor(20 × 5 / 13) + floor(20 × 7 / 13) = 32.
    expect(result).toMatchObject({
      actionWeight: 9n,
      beforeCap: 62n,
      cap: null,
      budget: 62n,
      remaining: 22n,
      sourceShare: 15n,
      layers: [{ share: 7n }, { share: 0n }, { share: 10n }],
      base: 32n,
      amount: 12n,
    });
  });

  it('rounds governance shares before applying the multiplier', () => {
    const result = calculateReward({ ...example, govPower: 1n, totalGovPower: 3n });
    expect(result.govRatio).toBe(333333333333333333n);
    expect(result.cap).toBe(133333333333333333200n);
  });

  it('rounds the minimum vote requirement up and excludes cancelled proposals', () => {
    const below = calculateReward({
      ...example,
      voteThreshold: 5n * percent,
      votes: 5n,
      totalVotes: 101n,
    });
    expect(below.minVotes).toBe(6n);
    expect(below.amount).toBe(0n);
    expect(calculateReward({ ...example, cancelled: true }).serviceReward).toBe(0n);
  });

  it.each([
    'votes',
    'totalVotes',
    'totalWeight',
    'groupWeight',
    'totalScore',
    'groupScore',
    'totalGovPower',
    'partnerRatio',
  ] as const)('gives zero when %s is zero', (key) =>
    expect(calculateReward({ ...example, [key]: 0n }).amount).toBe(0n),
  );
});

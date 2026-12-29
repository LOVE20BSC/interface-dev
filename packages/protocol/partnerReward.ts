// Protocol ratios use 18 decimal places regardless of either token's precision.
export const PRECISION = 10n ** 18n;

export interface RewardInputs {
  proposalPool: bigint;
  votes: bigint;
  totalVotes: bigint;
  voteThreshold: bigint;
  cancelled: boolean;
  verifierRatio: bigint;
  multiplier: bigint;
  govPower: bigint;
  totalGovPower: bigint;
  totalWeight: bigint;
  groupWeight: bigint;
  actionReward: bigint;
  totalScore: bigint;
  groupScore: bigint;
  layers: readonly { ratio: bigint; score: bigint }[];
  partnerRatio: bigint;
}

function portion(amount: bigint, numerator: bigint, denominator = PRECISION) {
  return denominator === 0n ? 0n : (amount * numerator) / denominator;
}

// Mirrors Mint._proposalRewardVotes and GroupServiceMemberRewards. All amounts
// stay in the original token's smallest units. Each division is a rounding step.
export function calculateReward(input: RewardInputs) {
  const minVotes = (input.totalVotes * input.voteThreshold + PRECISION - 1n) / PRECISION;
  const serviceReward =
    input.cancelled || input.votes < minVotes
      ? 0n
      : portion(input.proposalPool, input.votes, input.totalVotes);
  const actionWeight = portion(input.actionReward, input.groupScore, input.totalScore);
  const beforeCap = portion(
    serviceReward,
    (PRECISION - input.verifierRatio) * input.groupWeight,
    PRECISION * input.totalWeight,
  );
  const govRatio = portion(PRECISION, input.govPower, input.totalGovPower);
  const capRatio = portion(govRatio, input.multiplier);
  const cap = input.multiplier === 0n ? null : portion(serviceReward, capRatio);
  const budget = cap !== null && cap < beforeCap ? cap : beforeCap;
  const layers = input.layers.map(({ ratio, score }) => {
    const layerBudget = portion(budget, ratio);
    const contribution = portion(input.actionReward, score, input.totalScore);
    const share = actionWeight === 0n ? 0n : portion(layerBudget, contribution, input.groupWeight);
    return { ratio, score, budget: layerBudget, contribution, share };
  });
  const remaining = layers.reduce((sum, layer) => sum - layer.budget, budget);
  const sourceShare = portion(remaining, actionWeight, input.groupWeight);
  const base = layers.reduce((sum, layer) => sum + layer.share, sourceShare);
  return {
    minVotes,
    serviceReward,
    actionWeight,
    beforeCap,
    govRatio,
    capRatio,
    cap,
    budget,
    layers,
    remaining,
    sourceShare,
    base,
    amount: portion(base, input.partnerRatio),
  };
}

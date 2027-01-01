import {
  decodeAbiParameters,
  encodeAbiParameters,
  isAddress,
  parseAbiParameters,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { parseAmount } from './voting';

const lp = parseAbiParameters('(address joinTokenAddress,uint256 govRatioMultiplier)');
const service = parseAbiParameters(
  '(address actionTokenAddress,uint256 govRatioMultiplier,uint256 publicVerifierRatio,uint256[] providerIncentiveRatios)',
);
const group = parseAbiParameters(
  '(address joinTokenAddress,uint256 activationStakeAmount,uint256 minJoinAmount,uint256 maxJoinAmountRatio,uint256 verifierStakeAmount,uint256 verifierPunishmentRatio,uint256 providerTraceDepth,string[] verificationKeys,string[] verificationDescriptions)',
);

export type ActionType = 'lp' | 'group' | 'service';
export interface ActionConfig {
  asset: string;
  multiplier: string;
  verifierRatio: string;
  providers: string[];
  activation: string;
  minAmount: string;
  maxRatio: string;
  deposit: string;
  punishment: string;
  layers: string;
  fields: { name: string; description: string }[];
}
export const byteLength = (s: string) => new TextEncoder().encode(s).length;
export function validAddress(value: string): value is Address {
  return isAddress(value) && value !== zeroAddress;
}
function amount(s: string, decimals = 18) {
  const result = parseAmount(s, decimals);
  if (result === undefined) throw Error('invalidParams');
  return result;
}
const unit = 10n ** 18n;
function ratio(s: string, allowLimits = false) {
  const result = amount(s, 16);
  if (result > unit || (!allowLimits && (!result || result === unit))) throw Error('invalidParams');
  return result;
}
// Proposal form policy only. Existing proposals may have any number of layers.
export const proposalProviderLayers = 2;

export function providerShares(providers: readonly string[]) {
  if (providers.length > proposalProviderLayers) return;
  const shares: bigint[] = [];
  let total = 0n;
  for (const item of providers) {
    const share = parseAmount(item, 16);
    if (share === undefined) return;
    total += share;
    shares.push(share);
  }
  return { shares, total };
}
export function encodeConfig(type: ActionType, values: ActionConfig, decimals: number) {
  const { asset, fields } = values;
  if (!validAddress(asset)) throw Error('invalidAsset');
  if (type === 'lp')
    return encodeAbiParameters(lp, [
      { joinTokenAddress: asset, govRatioMultiplier: amount(values.multiplier) },
    ]);
  if (type === 'service') {
    const layers = providerShares(values.providers);
    if (!layers || layers.total > unit) throw Error('invalidLayers');
    return encodeAbiParameters(service, [
      {
        actionTokenAddress: asset,
        govRatioMultiplier: amount(values.multiplier),
        publicVerifierRatio: ratio(values.verifierRatio),
        providerIncentiveRatios: layers.shares,
      },
    ]);
  }
  const minJoinAmount = amount(values.minAmount, decimals);
  const depth = amount(values.layers.trim() || '0', 0);
  if (!minJoinAmount || depth > BigInt(proposalProviderLayers)) throw Error('invalidParams');
  const names = fields.map((field) => field.name);
  if (
    fields.length > 16 ||
    new Set(names).size !== names.length ||
    fields.some(
      (f) => !f.name.trim() || byteLength(f.name) > 1024 || byteLength(f.description) > 1024,
    )
  )
    throw Error('invalidField');
  const result = encodeAbiParameters(group, [
    {
      joinTokenAddress: asset,
      activationStakeAmount: amount(values.activation),
      minJoinAmount,
      maxJoinAmountRatio: ratio(values.maxRatio, true),
      verifierStakeAmount: amount(values.deposit),
      verifierPunishmentRatio: ratio(values.punishment),
      providerTraceDepth: depth,
      verificationKeys: names,
      verificationDescriptions: fields.map((field) => field.description),
    },
  ]);
  if (result.length > 2 + 2 * 16384) throw Error('creationTooLong');
  return result;
}

export function decodeConfig(kind: ActionType, data: Hex) {
  if (kind === 'lp') return decodeAbiParameters(lp, data)[0];
  if (kind === 'service') return decodeAbiParameters(service, data)[0];
  return decodeAbiParameters(group, data)[0];
}

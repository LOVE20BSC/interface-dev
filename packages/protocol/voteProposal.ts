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
const unit = 10n ** 18n;
export const maxCreationBytes = 16384;
// Proposal form policy only. Existing proposals may have any number of layers.
export const proposalProviderLayers = 2;

export type NumericField = Exclude<keyof ActionConfig, 'asset' | 'fields' | 'providers'>;
type RatioIssue = 'required' | 'openRatio' | 'closedRatio';
type ConfigIssue =
  RatioIssue | 'invalidDepth' | 'positiveAmount' | 'nonnegativeAmount' | 'tooLarge';
export interface ConfigCheck {
  errors: Partial<Record<NumericField, ConfigIssue>>;
  providers: (RatioIssue | undefined)[];
  fields: { name?: 'required' | 'textTooLong' | 'duplicateField'; description?: 'textTooLong' }[];
  total?: bigint;
  issue?: 'invalidAsset' | 'invalidLayers' | 'invalidField' | 'creationTooLong';
  creationData?: Hex;
}

function ratioIssue(
  input: string,
  value: bigint | undefined,
  exclusive: boolean,
): RatioIssue | undefined {
  if (!input) return 'required';
  if (value === undefined || value > unit || (exclusive && (value === 0n || value === unit)))
    return exclusive ? 'openRatio' : 'closedRatio';
}

export function checkConfig(
  type: ActionType,
  values: ActionConfig,
  decimals?: number,
): ConfigCheck {
  const { asset, fields } = values;
  const result: ConfigCheck = { errors: {}, providers: [], fields: [] };
  const { errors } = result;

  function amount(key: 'activation' | 'deposit' | 'multiplier' | 'minAmount', precision = 18) {
    const input = values[key];
    const value = parseAmount(input, precision);
    if (!input) errors[key] = 'required';
    else if (
      value === undefined &&
      /^\d+(?:\.\d+)?$/.test(input) &&
      (input.split('.')[1]?.length ?? 0) <= precision
    )
      errors[key] = 'tooLarge';
    else if (value === undefined || (key === 'minAmount' && value === 0n))
      errors[key] = key === 'minAmount' ? 'positiveAmount' : 'nonnegativeAmount';
    return value;
  }

  function ratio(key: 'verifierRatio' | 'punishment' | 'maxRatio') {
    const value = parseAmount(values[key], 16);
    const issue = ratioIssue(values[key], value, key !== 'maxRatio');
    if (issue) errors[key] = issue;
    return issue ? undefined : value;
  }

  if (!validAddress(asset)) result.issue = 'invalidAsset';
  if (type !== 'group') {
    const govRatioMultiplier = amount('multiplier');
    if (type === 'lp') {
      if (validAddress(asset) && govRatioMultiplier !== undefined)
        result.creationData = encodeAbiParameters(lp, [
          { joinTokenAddress: asset, govRatioMultiplier },
        ]);
      return result;
    }
    const publicVerifierRatio = ratio('verifierRatio');
    const shares = values.providers.map((input) => parseAmount(input, 16));
    result.providers = values.providers.map((input, i) => ratioIssue(input, shares[i], false));
    if (shares.every((v) => v !== undefined)) {
      result.total = shares.reduce((sum, v) => sum + v, 0n);
      if (result.total > unit || shares.length > proposalProviderLayers)
        result.issue = 'invalidLayers';
      else if (
        validAddress(asset) &&
        govRatioMultiplier !== undefined &&
        publicVerifierRatio !== undefined
      )
        result.creationData = encodeAbiParameters(service, [
          {
            actionTokenAddress: asset,
            govRatioMultiplier,
            publicVerifierRatio,
            providerIncentiveRatios: shares,
          },
        ]);
    } else result.issue = 'invalidLayers';
    return result;
  }

  const activationStakeAmount = amount('activation');
  const minJoinAmount = decimals === undefined ? undefined : amount('minAmount', decimals);
  const maxJoinAmountRatio = ratio('maxRatio');
  const verifierStakeAmount = amount('deposit');
  const verifierPunishmentRatio = ratio('punishment');
  const providerTraceDepth = parseAmount(values.layers.trim() || '0', 0);
  if (providerTraceDepth === undefined || providerTraceDepth > BigInt(proposalProviderLayers))
    errors.layers = 'invalidDepth';
  const names = fields.map((field) => field.name);
  result.fields = fields.map(({ name, description }, i) => {
    const issues: ConfigCheck['fields'][number] = {};
    if (!name.trim()) issues.name = 'required';
    else if (byteLength(name) > 1024) issues.name = 'textTooLong';
    else if (names.indexOf(name) !== i) issues.name = 'duplicateField';
    if (byteLength(description) > 1024) issues.description = 'textTooLong';
    return issues;
  });
  if (fields.length > 16 || result.fields.some((f) => f.name || f.description))
    result.issue = 'invalidField';
  if (
    !validAddress(asset) ||
    result.issue ||
    errors.layers ||
    !minJoinAmount ||
    activationStakeAmount === undefined ||
    verifierStakeAmount === undefined ||
    maxJoinAmountRatio === undefined ||
    verifierPunishmentRatio === undefined ||
    providerTraceDepth === undefined
  )
    return result;
  const data = encodeAbiParameters(group, [
    {
      joinTokenAddress: asset,
      activationStakeAmount,
      minJoinAmount,
      maxJoinAmountRatio,
      verifierStakeAmount,
      verifierPunishmentRatio,
      providerTraceDepth,
      verificationKeys: names,
      verificationDescriptions: fields.map((field) => field.description),
    },
  ]);
  if (data.length > 2 + 2 * maxCreationBytes) result.issue = 'creationTooLong';
  else result.creationData = data;
  return result;
}

export function encodeConfig(type: ActionType, values: ActionConfig, decimals: number) {
  const { creationData, issue } = checkConfig(type, values, decimals);
  if (!creationData) throw Error(issue ?? 'invalidParams');
  return creationData;
}

export function decodeConfig(kind: ActionType, data: Hex) {
  if (kind === 'lp') return decodeAbiParameters(lp, data)[0];
  if (kind === 'service') return decodeAbiParameters(service, data)[0];
  return decodeAbiParameters(group, data)[0];
}

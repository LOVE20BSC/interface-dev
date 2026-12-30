import { isAddress } from 'viem';
import { themes, type Lang, type Theme } from './copy';
import { deployment } from '../../packages/chain/deployment';
import { local, type Identity } from '../../packages/chain/wallet';
import { positiveId } from '../../packages/protocol/action';
const scope = [
  'love20',
  deployment.target,
  deployment.chainId,
  deployment.addresses.Launch.toLowerCase(),
  '',
].join(':');
export function saved(key: string) {
  try {
    return localStorage.getItem(scope + key);
  } catch {
    return null;
  }
}
export function save(key: string, value: string) {
  try {
    localStorage.setItem(scope + key, value);
  } catch {
    /* Storage can be disabled in wallet webviews. */
  }
}
export function language(): Lang {
  return saved('language') === 'en' ? 'en' : 'zh';
}
export function theme(): Theme {
  const name = saved('theme');
  return name && Object.hasOwn(themes.zh, name) ? (name as Theme) : 'dark';
}
export function rolesForTesting(testInstance?: string) {
  return __LOCAL__ && (local || testInstance) ? __SCENARIOS__.roles : [];
}
export function getRole(id: string, testInstance?: string) {
  const x = rolesForTesting(testInstance).find((item) => item.id === id);
  return x
    ? { role: x.id, name: x.name, account: x.address, id: BigInt(x.memberId), testInstance }
    : undefined;
}
export function firstIdentity() {
  return getRole(saved('role') ?? 'member');
}

// A refresh may restore a wallet only in this tab, for this deployment and site.
// The wallet still has to confirm the account and chain before we use this hint.
const walletKey =
  scope + 'wallet:' + deployment.digest + ':' + new URL('./', location.href).pathname;

export function saveWalletHint(identity?: Identity) {
  try {
    if (!identity || identity.role) sessionStorage.removeItem(walletKey);
    else sessionStorage.setItem(walletKey, identity.account + ':' + identity.id);
  } catch {
    // Connecting still works if the wallet browser disables session storage.
  }
}

export function walletHint() {
  try {
    const [account, id] = sessionStorage.getItem(walletKey)?.split(':') ?? [];
    if (account && isAddress(account)) return { account, id: positiveId(id) ?? 0n };
  } catch {
    return undefined;
  }
}

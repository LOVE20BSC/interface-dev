import { themes, type Lang, type Theme } from './copy';
import { deployment } from '../../packages/chain/deployment';
import { local } from '../../packages/chain/wallet';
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

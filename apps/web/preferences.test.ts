import { afterEach, expect, it, vi } from 'vitest';
import { firstIdentity, rolesForTesting, save } from './preferences';

vi.hoisted(() => {
  vi.stubGlobal('__LOCAL__', true);
  vi.stubGlobal('__E2E__', false);
  vi.stubGlobal('location', new URL('http://127.0.0.1:5190/'));
});
vi.mock('../../packages/chain/deployment', () => ({
  deployment: { target: 'dev', chainId: 31337, addresses: { Launch: '0x01' }, digest: 'dev' },
}));

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])(
  'restores test identities only on the Playwright server (enabled: %s)',
  (enabled) => {
    vi.stubGlobal('__E2E__', enabled);
    const roles = [
      { id: 'member', memberId: '2', address: '0x01', name: 'Member' },
      { id: 'governor', memberId: '5', address: '0x01', name: 'Governor' },
    ];
    vi.stubGlobal('__SCENARIOS__', { roles });
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    expect(rolesForTesting()).toEqual(enabled ? roles : []);
    expect(firstIdentity()?.id).toBe(enabled ? 2n : undefined);
    save('role', 'governor');
    expect(firstIdentity()?.id).toBe(enabled ? 5n : undefined);
  },
);

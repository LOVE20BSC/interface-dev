import { getAddress, type Address, type Chain, type EIP1193Provider } from 'viem';
import {
  checkWalletCooldown,
  ensureWalletNetwork,
  readForConnection,
  walletErrorKind,
  WalletReadError,
} from './walletNetwork';

export type WalletStage = 'walletConnect' | 'walletSwitch' | 'waitAccount' | 'waitNetwork';

// A request from another tab can finish without an event reaching this page.
// Only read wallet state while waiting, never repeat a permission or switch prompt.
function waitForWallet<T>(
  provider: EIP1193Provider,
  event: 'accountsChanged' | 'chainChanged',
  signal: AbortSignal,
  read: () => Promise<T | undefined>,
) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    let done = false;
    let reading = false;
    const timeout = setTimeout(() => fail(Error('walletTimeout')), 60_000);
    const poll = setInterval(check, 1500);
    function cleanup() {
      done = true;
      clearInterval(poll);
      clearTimeout(timeout);
      provider.removeListener(event, check);
      signal.removeEventListener('abort', abort);
    }
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    function abort() {
      fail(signal.reason);
    }
    async function check() {
      if (done || reading) return;
      reading = true;
      try {
        const value = await read();
        if (!done && value !== undefined) {
          cleanup();
          resolve(value);
        }
      } catch (error) {
        if (!done && walletErrorKind(error) !== 'unavailable') fail(error);
      } finally {
        reading = false;
      }
    }
    signal.addEventListener('abort', abort, { once: true });
    provider.on(event, check);
    void check();
  });
}

export async function connectWallet(
  provider: EIP1193Provider,
  chain: Chain,
  signal: AbortSignal,
  notify: (stage: WalletStage) => void,
  beforeSwitch?: () => Promise<unknown>,
  assertCurrent?: () => void,
): Promise<Address> {
  const active = () => {
    signal.throwIfAborted();
    assertCurrent?.();
  };
  const accounts = () => provider.request({ method: 'eth_accounts' });
  active();
  notify('walletConnect');
  let [selected] = await readForConnection('walletAccountsUnavailable', accounts, active);
  active();
  if (!selected) {
    try {
      [selected] = await provider.request({ method: 'eth_requestAccounts' });
    } catch (error) {
      active();
      if (walletErrorKind(error) !== 'unavailable') throw error;
      checkWalletCooldown(error);
      notify('waitAccount');
      selected = await waitForWallet(
        provider,
        'accountsChanged',
        signal,
        async () => (await accounts())[0],
      );
    }
  }
  active();
  if (!selected) throw Error('walletNoAccount');
  const address = getAddress(selected);
  notify('walletSwitch');
  if (beforeSwitch) await readForConnection('rpcDeploymentUnavailable', beforeSwitch, active);
  try {
    await ensureWalletNetwork(provider, chain, active);
  } catch (error) {
    active();
    if (error instanceof WalletReadError || walletErrorKind(error) !== 'unavailable') throw error;
    checkWalletCooldown(error);
    notify('waitNetwork');
    await waitForWallet(provider, 'chainChanged', signal, async () => {
      const id = await provider.request({ method: 'eth_chainId' });
      return Number(id) === chain.id ? id : undefined;
    });
  }
  active();
  return address;
}

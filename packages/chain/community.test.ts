import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAddress, zeroAddress, type Address } from 'viem';
import {
  communityBySymbol,
  readChildren,
  readCommunity,
  readCommunityLinks,
  uniqueAddresses,
} from './community';

const { readContract } = vi.hoisted(() => ({ readContract: vi.fn() }));
vi.mock('./deployment', () => ({
  addresses: { Launch: '0x0000000000000000000000000000000000000011' },
  client: { readContract },
}));
const first = getAddress('0x00000000000000000000000000000000000000aa');
const wrapped = getAddress('0x00000000000000000000000000000000000000bb');
const child = getAddress('0x00000000000000000000000000000000000000cc');
const second = getAddress('0x00000000000000000000000000000000000000dd');
const symbols = new Map<Address, string>([
  [first, 'TestLOVE20'],
  [child, 'TestREAD20'],
  [second, 'Test书友'],
]);

beforeEach(() => {
  readContract.mockReset().mockImplementation(async ({ functionName, args, address }) => {
    switch (functionName) {
      case 'isLOVE20Token':
        return symbols.has(args[0]);
      case 'symbol':
        return symbols.get(address);
      case 'tokenAddressBySymbol':
        return [...symbols.entries()].find(([, symbol]) => symbol === args[0])?.[0] ?? zeroAddress;
      case 'parentToken':
        return args[0] === first ? wrapped : first;
      case 'childTokens':
        return args[1] === 0n ? [[child], 2n] : [[second], 2n];
      default:
        throw Error('unexpected method');
    }
  });
});

describe('registered token communities', () => {
  it('resolves the exact on-chain symbol at one block, including non-Latin symbols', async () => {
    expect(await communityBySymbol(' Test书友 ', 80n)).toEqual({
      address: second,
      symbol: 'Test书友',
    });
    expect(readContract.mock.calls.map(([call]) => call.functionName)).toEqual([
      'tokenAddressBySymbol',
      'isLOVE20Token',
      'symbol',
    ]);
    expect(readContract.mock.calls.every(([call]) => call.blockNumber === 80n)).toBe(true);
    await expect(communityBySymbol('testread20', 80n)).rejects.toThrow('unregistered');
    await expect(communityBySymbol('READ20', 80n)).rejects.toThrow('unregistered');
  });
  it('filters the unregistered wrapped parent and unregistered saved records before reading symbols', async () => {
    const links = await readCommunityLinks(first, [wrapped, first], 80n);
    expect(links.communities).toEqual([]);
    expect(readContract.mock.calls.every(([call]) => call.functionName !== 'symbol')).toBe(true);
    await expect(readCommunity(wrapped, 80n)).rejects.toThrow('unregistered');
    await expect(readCommunity(zeroAddress, 80n)).rejects.toThrow('unregistered');
  });
  it('retains one copy of a registered parent across pins and visits', async () => {
    const links = await readCommunityLinks(child, [first, second, first, child], 80n);
    expect(links.parent).toBe(first);
    expect(links.communities).toEqual([
      { address: first, symbol: 'TestLOVE20' },
      { address: second, symbol: 'Test书友' },
    ]);
    expect(
      uniqueAddresses([null, false, zeroAddress, 'broken', first, first.toLowerCase(), second]),
    ).toEqual([first, second]);
  });
  it('pages children at one height, advancing by the actual returned count', async () => {
    expect(await readChildren(first, 80n, 0n)).toEqual({
      items: [{ address: child, symbol: 'TestREAD20' }],
      next: 1n,
      total: 2n,
    });
    expect(await readChildren(first, 80n, 1n)).toEqual({
      items: [{ address: second, symbol: 'Test书友' }],
      next: undefined,
      total: 2n,
    });
    expect(readContract.mock.calls.every(([call]) => call.blockNumber === 80n)).toBe(true);
    readContract.mockResolvedValueOnce([[], 4n]);
    await expect(readChildren(first, 80n, 1n)).rejects.toThrow('incompletePage');
  });
  it('distinguishes network failures from a missing community', async () => {
    readContract.mockRejectedValueOnce(Error('offline'));
    await expect(communityBySymbol('TestLOVE20', 80n)).rejects.toThrow('offline');
    readContract.mockResolvedValueOnce(first).mockRejectedValueOnce(Error('offline'));
    await expect(readCommunityLinks(child, [], 80n)).rejects.toThrow('offline');
  });
});

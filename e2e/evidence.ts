import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { test as base, expect, type Response } from '@playwright/test';
import {
  createPublicClient,
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionData,
  http,
  toFunctionSelector,
  toEventSelector,
  type Abi,
  type Hex,
} from 'viem';
import { endpoint } from './endpoint';
import deploymentLock from '../networks/dev/lock.json' with { type: 'json' };
import manifest from '../networks/dev/manifest.json' with { type: 'json' };

export { expect };
const dir = new URL('../networks/abis/', import.meta.url);
const deployments: Record<string, { address: string }> = manifest.contracts;
const contracts = readdirSync(dir)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map((name) => ({
    address: deployments[basename(name, '.json')].address.toLowerCase(),
    abi: JSON.parse(readFileSync(new URL(name, dir), 'utf8')) as Abi,
  }));
const client = createPublicClient({
  cacheTime: 0,
  transport: http(endpoint.href, { retryCount: 0 }),
});
const list = <T>(input: T | T[]): T[] => (Array.isArray(input) ? input : [input]);
function decode<T>(fn: () => T) {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
interface Call {
  id: number;
  method: string;
  params: unknown[];
}
interface RpcResult {
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: Hex };
}
interface Log {
  address: Hex;
  data: Hex;
  topics: [Hex, ...Hex[]];
  logIndex: Hex;
}
interface Receipt {
  transactionHash: Hex;
  blockNumber: Hex;
  blockHash: Hex;
  status: Hex;
  logs: Log[];
}

// Each Playwright worker runs one case at a time. Only explicit chain clients
// use this transport. The browser sends its own requests to the same node.
let collect: ((request: Call, response: RpcResult) => void) | undefined;
export async function recordedFetch(input: string | URL | Request, init?: RequestInit) {
  const capture = collect;
  const response = await fetch(input, init);
  if (capture && typeof init?.body === 'string' && response.ok) {
    const requests = list<Call>(JSON.parse(init.body));
    const results = list<RpcResult>(await response.clone().json());
    for (const request of requests) {
      const result = results.find((item) => item.id === request.id);
      if (result) capture(request, result);
    }
  }
  return response;
}

// Index the locked ABIs once so replaying hundreds of fixture transactions
// doesn't require scanning every unrelated contract for each selector.
const functions = new Map<string, Abi>();
const events = new Map<string, Abi>();
const errors = contracts.flatMap(({ abi }) => abi.filter((item) => item.type === 'error'));
for (const { address, abi } of contracts) {
  for (const item of abi) {
    if (item.type === 'function') functions.set(toFunctionSelector(item), [item]);
    if (item.type !== 'event' || item.anonymous) continue;
    // ERC-721 and ERC-20 share Transfer and Approval topics, but index different fields.
    const signature = toEventSelector(item) + ':' + item.inputs.filter((arg) => arg.indexed).length;
    events.set(address + ':' + signature, [item]);
    // Child tokens and pairs created in a case have no entry in the deployment manifest.
    if (!events.has(signature)) events.set(signature, [item]);
  }
}
function explain(log: Log) {
  const signature = log.topics[0] + ':' + (log.topics.length - 1);
  const local = events.get(log.address.toLowerCase() + ':' + signature) ?? events.get(signature);
  const decoded =
    local && decode(() => decodeEventLog({ abi: local, data: log.data, topics: log.topics }));
  return { ...log, decoded };
}
function explainCall({ method, params }: Call, response: RpcResult) {
  const { result, error } = response;
  if (method === 'eth_getTransactionReceipt' && result) {
    const receipt = result as Receipt;
    return { method, receipt: { ...receipt, logs: receipt.logs.map(explain) } };
  }
  if (method === 'eth_getLogs' && Array.isArray(result))
    return { method, params, result: result.map(explain) };
  const data = (params?.[0] as { data?: Hex } | undefined)?.data;
  const fn = data && functions.get(data.slice(0, 10));
  const revert = error?.data && decode(() => decodeErrorResult({ abi: errors, data: error.data! }));
  const invocation = data && fn && decode(() => decodeFunctionData({ abi: fn, data }));
  return { method, params, result, error, invocation, revert };
}
const include = new Set([
  'eth_call',
  'eth_sendTransaction',
  'eth_getTransactionReceipt',
  'eth_getLogs',
  'eth_getBalance',
  'eth_getTransactionCount',
  'eth_blockNumber',
  'evm_snapshot',
  'evm_revert',
]);
function relevant(item: Call, response: RpcResult) {
  return (
    !!response.error ||
    item.method === 'evm_setNextBlockTimestamp' ||
    item.method === 'anvil_mine' ||
    item.method.startsWith('anvil_set') ||
    (include.has(item.method) && response.result != null)
  );
}
function stringify(value: unknown) {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? String(v) : v));
}
async function chainState() {
  const [block, pool, interval, auto] = await Promise.all([
    client.getBlock(),
    client.request<{ Parameters: []; ReturnType: { pending: Hex; queued: Hex } }>({
      method: 'txpool_status',
      params: [],
    }),
    client.request<{ Parameters: []; ReturnType: number | null }>({
      method: 'anvil_getIntervalMining',
      params: [],
    }),
    client.request<{ Parameters: []; ReturnType: boolean }>({
      method: 'anvil_getAutomine',
      params: [],
    }),
  ]);
  return {
    height: block.number,
    hash: block.hash,
    stateRoot: block.stateRoot,
    pool,
    interval,
    auto,
  };
}

// Browser and independent client records share the response timeline. The
// Playwright trace keeps the UI actions and assertions that caused each read.
export const test = base.extend<{ evidence: void }>({
  evidence: [
    async ({ page }, use, info) => {
      const node = await client.request<{
        Parameters: [];
        ReturnType: {
          chainId: number;
          clientVersion: string;
          forkedNetwork: unknown;
          instanceId: string;
        };
      }>({ method: 'anvil_metadata', params: [] });
      expect(node.chainId).toBe(31337);
      expect(node.clientVersion).toMatch(/^anvil\//i);
      expect(node.forkedNetwork).toBeNull();
      const before = await chainState();
      expect(before.pool).toEqual({ pending: '0x0', queued: '0x0' });
      const calls: { order: number; [field: string]: unknown }[] = [];
      const references: { order: number; [field: string]: unknown }[] = [];
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const writes = new Set<Hex>();
      const receipts = new Set<Hex>();
      const tasks: Promise<void>[] = [];
      const routes: string[] = [];
      let reads = 0;
      let checks = 0;
      const unknownEvents = new Set<string>();
      let sequence = 0;
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) routes.push(new URL(frame.url()).hash);
      });
      collect = (item, response) => {
        if (!relevant(item, response)) return;
        if (item.method === 'eth_call' && !response.error) checks++;
        references.push({ order: sequence++, ...explainCall(item, response) });
      };
      async function record(response: Response, order: number) {
        const batch = list<Call>(response.request().postDataJSON());
        const results = list<RpcResult>(await response.json());
        for (const item of batch) {
          const result = results.find((r) => r.id === item.id);
          if (!result || !relevant(item, result)) continue;
          const { method } = item;
          if (method === 'eth_call' && !result.error) reads++;
          if (method === 'eth_sendTransaction' && !result.error) writes.add(result.result as Hex);
          if (method === 'eth_getTransactionReceipt' && result.result) {
            const receipt = result.result as Receipt;
            if (receipts.has(receipt.transactionHash)) continue;
            receipts.add(receipt.transactionHash);
          }
          const entry = explainCall(item, result);
          for (const log of entry.receipt?.logs ?? []) {
            if (!log.decoded) unknownEvents.add(log.address + ':' + log.topics[0]);
          }
          calls.push({ order, ...entry });
        }
      }
      const listen = (response: Response) => {
        if (
          response.request().method() !== 'POST' ||
          new URL(response.url()).origin !== endpoint.origin
        )
          return;
        // A change of page or identity can interrupt an in-flight read.
        const order = sequence++;
        tasks.push(
          record(response, order).catch((err: Error) => {
            calls.push({ order, interrupted: err.message });
          }),
        );
      };
      page.on('response', listen);
      try {
        await use();
      } finally {
        collect = undefined;
        page.off('response', listen);
        await Promise.all(tasks);
        const after = await chainState();
        const artifacts = info.attachments.map(({ name, body, path }, index) => {
          if (!body) return path && basename(path);
          const file = String(index + 1) + '-' + basename(name);
          writeFileSync(info.outputPath(file), body);
          return file;
        });
        calls.sort((a, b) => a.order - b.order);
        const out = info.outputPath('chain-and-ui.json');
        writeFileSync(
          out,
          stringify({
            title: info.title,
            source: basename(info.file),
            line: info.line,
            chainId: node.chainId,
            instance: node.instanceId,
            deploymentLock,
            before,
            after,
            routes,
            reads,
            checks,
            writes: [...writes],
            artifacts,
            pageErrors,
            calls,
            references,
          }),
        );
        await info.attach('chain-and-ui.json', { path: out, contentType: 'application/json' });
        if (info.status === info.expectedStatus) {
          expect(pageErrors, 'Unhandled browser errors').toEqual([]);
          expect([...unknownEvents], 'Undecoded browser receipt logs').toEqual([]);
          expect(reads, 'Browser must read the deployed contracts').toBeGreaterThan(0);
          expect(checks, 'Case must query the contract independently').toBeGreaterThan(0);
          for (const hash of writes)
            expect(receipts, 'Every sent transaction must have a receipt: ' + hash).toContain(hash);
          expect(after.pool, 'Transactions left by the case').toEqual(before.pool);
          expect([after.auto, after.interval]).toEqual([before.auto, before.interval]);
          if (!before.interval)
            expect(after, 'Chain state after snapshot rollback').toEqual(before);
        }
      }
    },
    { auto: true },
  ],
});

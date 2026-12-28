// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const EXPORT_DIR = resolve(process.cwd(), '../anvil/export');
const SUBMIT_ABI_FILE = resolve(EXPORT_DIR, 'abis/Submit.json');
const PHASE_ABI_FILE = resolve(EXPORT_DIR, 'abis/Phase.json');
const LP_EXECUTOR_ABI_FILE = resolve(EXPORT_DIR, 'abis/LpExecutor.json');
const VERIFY_SCRIPT = resolve(process.cwd(), 'scripts/verify/gov-core-contract.mjs');

describe.skipIf(!existsSync(SUBMIT_ABI_FILE))('治理合约线离线 ABI 预检', () => {
  it('脚本动态导入 Anvil 导出并编码当前 executor tuple 与事件字段', () => {
    const output = execFileSync(process.execPath, [VERIFY_SCRIPT, '--offline'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, ANVIL_EXPORT_DIR: EXPORT_DIR },
    });
    expect(output).toContain('[offline] encoded Submit.submitNewProposal');
    expect(output).toContain('[offline] encoded Submit.submit\n');
    expect(output).toContain('[offline] encoded Vote.vote');
    expect(output).toContain('[offline] verified error Submit.RoundNotCurrent');
    expect(output).toContain('[offline] verified error Vote.RoundNotCurrent');
    expect(output).toContain('[offline] encoded Mint.mintProposalReward');
    expect(output).toContain(
      '[offline] verified Submit.ProposalCreated(tokenAddress,proposalId,authorId,executor,executorMode,creationData,title,details)',
    );
    expect(output).toContain('[offline] verified error Submit.CallbackExecutorNotContract');
    expect(output).toContain('[offline] verified error Mint.NotProposalExecutor');
    expect(output).toContain('[offline] verified Stake.govPower');
    expect(output).toContain('[gov-core-contract] offline ABI preflight PASS');
  });

  it('即使使用 --offline 也拒绝宿主保留端口 8557', () => {
    const result = spawnSync(
      process.execPath,
      [VERIFY_SCRIPT, '--offline', '--rpc', 'http://127.0.0.1:8557'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, ANVIL_EXPORT_DIR: EXPORT_DIR },
      },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('拒绝在 8557 上运行');
  });

  it('Phase 暴露首个阶段边界，LpExecutor 暴露 G15 使用的创建接口', () => {
    const phaseAbi = JSON.parse(readFileSync(PHASE_ABI_FILE, 'utf8')) as {
      type: string;
      name?: string;
      inputs?: readonly { name: string; type: string }[];
    }[];
    const lpExecutorAbi = JSON.parse(readFileSync(LP_EXECUTOR_ABI_FILE, 'utf8')) as {
      type: string;
      name?: string;
      inputs?: readonly { name: string; type: string }[];
      outputs?: readonly { name: string; type: string }[];
    }[];

    expect(
      phaseAbi.some(
        (entry) =>
          entry.type === 'function' && entry.name === 'ORIGIN_BLOCKS' && !entry.inputs?.length,
      ),
    ).toBe(true);

    const onProposalCreated = lpExecutorAbi.find(
      (entry) => entry.type === 'function' && entry.name === 'onProposalCreated',
    );
    expect(onProposalCreated?.inputs?.map(({ name, type }) => [name, type])).toEqual([
      ['tokenAddress', 'address'],
      ['proposalId', 'uint256'],
      ['creationData', 'bytes'],
    ]);

    const joinTokenAddress = lpExecutorAbi.find(
      (entry) => entry.type === 'function' && entry.name === 'joinTokenAddress',
    );
    expect(joinTokenAddress?.outputs?.map(({ name, type }) => [name, type])).toEqual([
      ['joinedTokenAddress', 'address'],
    ]);
  });
});

import { decodeFunctionData, formatEther, numberToHex, toFunctionSelector } from 'viem';
import { endpoint } from './endpoint';
import { test, expect } from './evidence';
import { abi, account, rpc, token } from './launchFixture';
import { expectedNumber } from './numbers';
import {
  checkWidth,
  group,
  isolated,
  latest,
  nextRound,
  read,
  rejected,
  select,
  unit,
} from './governanceFixture';

test('治理者 #5 在两个行动分别选举、混合批量投票、单项追投和回查票源', async ({ page }) => {
  await isolated(page, async () => {
    const ui = (name: string) => page.getByTestId('gov-' + name);
    const round = await read<bigint>('Vote', 'currentRound');
    const key = [token, round];
    const [shares, boost, period] = await read<bigint[]>('Stake', 'memberStake', token, 5n);
    const power = shares * period;
    const balance = power - 100n * unit;
    const [total, ratio, [, lp]] = await Promise.all([
      read<bigint>('Stake', 'totalGovPower', ...key),
      read<bigint>('Mint', 'PROPOSAL_REWARD_MIN_VOTE_RATIO'),
      read<bigint[]>('Stake', 'totalStake', token),
    ]);
    const line = (total * ratio + unit - 1n) / unit;
    const tally = () =>
      read<bigint[]>('Vote', 'voteAmountsByMemberIdByProposalIds', ...key, 5n, [1n, 2n, 3n, 4n]);
    const assignment = (action: bigint) =>
      read<bigint[]>(group, 'voteAmountsByVerifierIds', ...key, action, [1n, 6n]);
    async function checkAmount(name: string, value: bigint, suffix = '') {
      const compact = expectedNumber(value);
      const exact = formatEther(value);
      await expect(ui(name)).toHaveText(compact + suffix);
      const button = ui(name).getByRole('button').first();
      if (compact.replaceAll(',', '') === exact) {
        await expect(button).toHaveCount(0);
        return;
      }
      await button.click();
      const full = page.getByRole('dialog', { name: '完整数值' });
      await expect(full.locator('b')).toHaveText(exact);
      await full.getByRole('button', { name: '关闭' }).click();
    }
    await test.step('用质押份额和承诺期复算票数，核对社区参考线与原始票源', async () => {
      await select(page, 'governor');
      expect(await read('Vote', 'maxVoteAmount', token, 5n)).toBe(power);
      expect(await tally()).toEqual([40n, 20n, 25n, 15n].map((n) => n * unit));
      await checkAmount('power', power);
      await checkAmount('boost', boost);
      await checkAmount('available', balance);
      await expect(ui('cast')).toHaveText('100');
      await checkAmount('reference', line, ' 票 · ' + formatEther(ratio * 100n) + '%');
      await page.getByRole('link', { name: '我的治理记录' }).click();
      await expect(ui('history-round')).toHaveValue(String(round));
      await checkAmount('history-line', line);
      await checkWidth(page);
      await page.getByTestId('nav-governance').click();
      await page.getByRole('button', { name: '社区', exact: true }).click();
      await checkAmount('power', total);
      await expect(page.getByRole('link', { name: /社区流动性质押/ }).locator('strong')).toHaveText(
        expectedNumber(lp) + ' LP',
      );
      await page.getByRole('button', { name: '我的', exact: true }).click();
      await checkWidth(page);
    });
    const stake = await read<bigint>(group, 'requiredVerifierStake', token, 2n);
    const funds = () => read<bigint>('LOVE20Token', 'balanceOf', account('owner'));
    const before = await funds();
    await test.step('成员 #1 在行动 #2 报名，核对社区币质押和候选事件', async () => {
      await select(page, 'owner');
      await ui('row-2')
        .getByRole('link', { name: /新成员答疑/ })
        .click();
      await ui('candidates-2').click();
      await expect(ui('registration-2')).toHaveCount(0);
      await page.getByRole('link', { name: '报名参选' }).click();
      await ui('statement-2').fill('我来核对答疑记录。');
      await ui('join-2').click();
      await expect(ui('registration-success')).toContainText('报名参选');
      await expect(ui('exit-2')).toBeVisible();
      expect(await funds()).toBe(before - stake);
      const receipt = await latest(page);
      expect(receipt.events(group, 'VerifierCandidateJoined')).toEqual([
        {
          tokenAddress: token,
          actionId: 2n,
          verifierId: 1n,
          round,
          description: '我来核对答疑记录。',
        },
      ]);
      expect(receipt.events(group, 'VerifierStakeDeposited')).toEqual([
        { tokenAddress: token, actionId: 2n, verifierId: 1n, round, amount: stake },
      ]);
      expect(await read(group, 'verifierCandidateByRound', ...key, 2n, 1n)).toEqual([
        true,
        '我来核对答疑记录。',
      ]);
      await checkWidth(page);
      await page.getByRole('button', { name: '返回', exact: true }).click();
      await expect(ui('candidates-2')).toBeVisible();
      await page.getByRole('button', { name: '返回', exact: true }).click();
    });
    await test.step('先选候选人再分票，核对快捷百分比、未指定、超额和提案原文', async () => {
      await select(page, 'governor');
      await ui('batch').click();
      await expect(ui('candidates-1')).toContainText('选择候选人');
      await expect(ui('candidates-2')).toContainText('选择候选人');
      await ui('candidates-1').click();
      await ui('assign-1-6').click();
      await ui('amount-1').fill('13');
      await ui('row-2').getByRole('button', { name: '25%' }).click();
      await expect(ui('amount-2')).toHaveValue(formatEther((balance - 13n * unit) / 4n));
      await ui('row-2').getByRole('button', { name: '100%' }).click();
      await expect(ui('amount-2')).toHaveValue(formatEther(balance - 13n * unit));
      await checkAmount('allocated', balance);
      await expect(ui('left')).toHaveText('0');
      await ui('amount-3').fill('15');
      await expect(ui('left')).toHaveText('15');
      await expect(ui('send')).toBeDisabled();
      await ui('amount-2').fill('12');
      await ui('send').click();
      await expect(ui('row-2')).toContainText('请指定公共验证者');
      await ui('candidates-2').click();
      await ui('assign-2-1').click();
      await expect(ui('candidates-1')).toContainText('#6');
      await expect(ui('candidates-2')).toContainText('#1');
      await ui('row-2')
        .getByRole('button', { name: /新成员答疑/ })
        .click();
      await expect(ui('row-2').locator('.ov-prose').first()).toBeVisible();
      await expect(ui('amount-2')).toHaveValue('12');
      await ui('row-2')
        .getByRole('button', { name: /新成员答疑/ })
        .click();
      await checkAmount('left', balance - 40n * unit);
      await checkWidth(page);
    });
    await test.step('一次签名，三个 VoteCast 和两个验证者事件逐笔还原增量', async () => {
      await ui('send').click();
      await expect(ui('success')).toHaveText('投票成功');
      const receipt = await latest(page);
      const { args } = decodeFunctionData({ abi: abi('Vote'), data: receipt.tx.input });
      expect(args).toEqual([
        token,
        5n,
        [1n, 2n, 3n],
        [13n * unit, 12n * unit, 15n * unit],
        [numberToHex(6n, { size: 32 }), numberToHex(1n, { size: 32 }), '0x'],
        round,
      ]);
      let running = 100n * unit;
      expect(receipt.events('Vote', 'VoteCast')).toEqual(
        [13n, 12n, 15n].map((n, index) => {
          running += n * unit;
          return {
            tokenAddress: token,
            round,
            voterId: 5n,
            proposalId: BigInt(index + 1),
            voteAmount: n * unit,
            voteAmountTotal: running,
            totalVoteAmount: running,
            voterBoost: boost,
            totalVoterBoost: boost,
          };
        }),
      );
      expect(receipt.events(group, 'VerifierVoteRecorded')).toEqual([
        {
          tokenAddress: token,
          round,
          voterId: 5n,
          actionId: 1n,
          verifierId: 6n,
          voteAmountAdded: 13n * unit,
          voteAmountTotal: 53n * unit,
        },
        {
          tokenAddress: token,
          round,
          voterId: 5n,
          actionId: 2n,
          verifierId: 1n,
          voteAmountAdded: 12n * unit,
          voteAmountTotal: 12n * unit,
        },
      ]);
      expect(await tally()).toEqual([53n, 32n, 40n, 15n].map((n) => n * unit));
      expect(await assignment(1n)).toEqual([0n, 53n * unit]);
      expect(await assignment(2n)).toEqual([12n * unit, 20n * unit]);
      await checkAmount('available', balance - 40n * unit);
      await checkAmount('reference', line, ' 票 · ' + formatEther(ratio * 100n) + '%');
    });
    await test.step('单项追投只投提案，错误参数返回可解码原因，历史保留三种去向', async () => {
      await ui('row-2')
        .getByRole('link', { name: /新成员答疑/ })
        .click();
      await expect(page).toHaveURL(/#\/governance\?view=vote&id=2$/);
      await expect(ui('batch')).toHaveCount(0);
      await expect(ui('row-1')).toHaveCount(0);
      await expect(ui('candidates-2')).toHaveAccessibleName(/选择支持的公共验证者/);
      await expect(page.getByRole('button', { name: '返回', exact: true })).toBeVisible();
      await expect(page.getByTestId('overview-remaining')).toBeVisible();
      await expect(page.getByTestId('round-estimate')).toHaveText(/≈ \d{2}:\d{2}:\d{2}/);
      const countdown = await page.getByTestId('round-estimate').innerText();
      await expect(page.getByTestId('round-estimate')).not.toHaveText(countdown, { timeout: 2500 });
      await expect(ui('row-2').locator('.ov-prose')).toBeVisible();
      await page.getByText('执行信息与参数', { exact: true }).click();
      await expect(ui('row-2').getByText('执行器', { exact: true })).toBeVisible();
      await page.getByText('执行信息与参数', { exact: true }).click();
      await checkWidth(page);
      await ui('amount-2').fill('3');
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await expect(ui('batch')).toBeVisible();
      await expect(ui('amount-2')).toHaveCount(0);
      await ui('row-2')
        .getByRole('link', { name: /新成员答疑/ })
        .click();
      await expect(ui('amount-2')).toHaveValue('');
      await ui('amount-2').fill('1');
      await ui('candidates-2').click();
      await expect(page.getByTestId('gov-person-1')).toBeVisible();
      await expect(page.getByRole('link', { name: '报名参选' })).toBeVisible();
      await ui('only-2').click();
      await ui('send').click();
      await expect(ui('success')).toHaveText('投票成功');
      const receipt = await latest(page);
      expect(receipt.events(group, 'VerifierVoteRecorded')).toEqual([]);
      expect(receipt.events('Vote', 'VoteCast')).toMatchObject([
        { proposalId: 2n, voteAmount: unit, voteAmountTotal: 141n * unit },
      ]);
      expect(await assignment(2n)).toEqual([12n * unit, 20n * unit]);
      expect(
        await rejected('Vote', 'vote', [token, 5n, [1n], [power], [], round], 'VoteLimitExceeded'),
      ).toEqual([token, round, 5n, 141n * unit + power, power]);
      expect(
        await rejected(
          'Vote',
          'vote',
          [token, 5n, [1n, 2n], [unit, unit], ['0x', numberToHex(5n, { size: 32 })], round],
          'VerifierNotCandidate',
        ),
      ).toEqual([5n]);
      expect(await tally()).toEqual([53n, 33n, 40n, 15n].map((n) => n * unit));
      await ui('success').locator('..').getByRole('link', { name: '我的治理记录' }).click();
      await checkAmount('history-line', line);
      await expect(ui('row-2')).toContainText('Test链群主 #1 · 12 票');
      await expect(ui('row-2')).toContainText('Test公共验证者 #6 · 20 票');
      await expect(ui('row-2')).toContainText('只投提案 · 1 票');
      await checkWidth(page);
      await ui('history-round').selectOption(String(round - 1n));
      await expect(ui('row-1')).toContainText('Test公共验证者 #6 · 40 票');
      const previous = await read('Vote', 'totalVoteAmount', token, round - 1n);
      await checkAmount('history-line', (previous * ratio + unit - 1n) / unit);
      const selector = toFunctionSelector(
        'votedRoundsByMemberId(address,uint256,uint256,uint256,bool)',
      ).slice(2);
      let historyReads = 0;
      page.on('request', (request) => {
        if (request.url() === endpoint.href && request.postData()?.includes(selector))
          historyReads++;
      });
      const remaining = page.getByTestId('overview-remaining');
      const before = Number((await remaining.innerText()).replaceAll(',', ''));
      await rpc('anvil_mine', '0x1');
      await expect(remaining).toHaveText(String(before - 1));
      await rpc('anvil_mine', '0x1');
      await expect(remaining).toHaveText(String(before - 2));
      expect(historyReads).toBe(0);
      await ui('history-round').selectOption('1');
      await expect.poll(() => historyReads).toBeGreaterThan(0);
      expect(await read('Vote', 'totalVoteAmount', token, 1n)).toBe(0n);
      await checkAmount('history-line', 1n);
      await expect(page.getByText('票权上限')).toHaveCount(0);
    });
    await test.step('320px 英文五主题保留整行票权、参考线和行动原文', async () => {
      for (const theme of ['dark', 'sun', 'sea', 'jade', 'iris']) {
        await page.getByTestId('nav-apps').click();
        await page.getByTestId('open-appearance').click();
        await page.getByTestId('language-en').click();
        await page.getByTestId('theme-' + theme).click();
        await page.getByTestId('nav-governance').click();
        await expect(page.locator('html')).toHaveAttribute('data-skin', theme);
        await expect(ui('power')).toHaveText(expectedNumber(power));
        await expect(ui('reference')).toContainText(expectedNumber(line) + ' votes');
        await expect(ui('row-1')).toContainText('社群内容共创');
        for (const amount of ['power', 'available', 'reference']) {
          expect(
            await ui(amount).evaluate((element) => {
              const range = document.createRange();
              range.selectNodeContents(element.querySelector('button') ?? element);
              return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
            }),
            amount,
          ).toBe(1);
        }
        await checkWidth(page);
        if (theme === 'dark' || theme === 'iris')
          await test.info().attach('governance-' + theme + '.png', {
            body: await page.screenshot({ fullPage: true }),
            contentType: 'image/png',
          });
      }
    });
  });
});

test('两名候选人的履约、同票试算、退选保票、结清后恢复与往期名单', async ({ page }) =>
  isolated(page, async () => {
    const ui = (name: string) => page.getByTestId('gov-' + name);
    const round = await read('Vote', 'currentRound');
    const action = 2n;
    const verifier = 1n;
    const key = [token, action, verifier];
    const base = { tokenAddress: token, actionId: action, verifierId: verifier };
    const sender = account('owner');
    const statement = '逐项核对参与记录';
    const nextStatement = '下轮每晚公示答疑记录';
    const roster = () => read(group, 'verifierCandidateByRound', token, round, action, verifier);
    const amounts = () =>
      read<bigint[]>(group, 'voteAmountsByVerifierIds', token, round, action, [6n, verifier]);
    const balance = () => read('LOVE20Token', 'balanceOf', sender);
    const deposit = await read(group, 'requiredVerifierStake', token, action);
    const funds = await balance();
    const [leader, initial] = await amounts();
    const nomination = 12n * unit;
    const gap = leader - initial;
    expect(gap).toBeGreaterThan(nomination);
    const dialog = page.getByRole('dialog');
    const close = async () => {
      await page.getByRole('button', { name: '返回', exact: true }).click();
      await expect(ui('candidates-2')).toBeVisible();
    };
    async function open(role: string) {
      await select(page, role);
      await ui('row-2').locator('.ov-row').click();
      await ui('candidates-2').click();
      await page.getByRole('link', { name: '报名参选' }).click();
    }
    async function confirmed(method: string, event: string, label: string, description?: string) {
      await expect(ui('registration-success')).toContainText(label);
      const tx = await latest(page);
      expect(tx.tx.from.toLowerCase()).toBe(sender.toLowerCase());
      expect(decodeFunctionData({ abi: abi(group), data: tx.tx.input })).toEqual({
        functionName: method,
        args: [...key, ...(description ? [description] : [])],
      });
      return tx.events(group, event);
    }
    await test.step('报名，下一轮替换说明，当前说明保持在选举轮', async () => {
      await open('owner');
      await ui('statement-2').fill(statement);
      await ui('join-2').click();
      expect(
        await confirmed('joinVerifierCandidate', 'VerifierCandidateJoined', '报名参选', statement),
      ).toEqual([{ ...base, round, description: statement }]);
      await expect(ui('exit-2')).toBeVisible();
      expect(await balance()).toBe(funds - deposit);
      await ui('statement-2').fill(nextStatement);
      await ui('update-2').click();
      expect(
        await confirmed(
          'updateVerifierCandidateNextRound',
          'VerifierCandidateDescriptionUpdated',
          '修改下轮参选说明',
          nextStatement,
        ),
      ).toEqual([{ ...base, effectiveRound: round + 1n, description: nextStatement }]);
      expect(await roster()).toEqual([true, statement]);
      expect(
        await read(group, 'verifierCandidateByRound', token, round + 1n, action, verifier),
      ).toEqual([true, nextStatement]);
      await close();
      await page.getByRole('button', { name: '返回', exact: true }).click();
    });
    await test.step('核对社区当期待验证人数、下轮职责和五轮履约，试填同票和反超后保留草稿', async () => {
      await select(page, 'governor');
      await ui('row-2')
        .getByRole('link', { name: /新成员答疑/ })
        .click();
      await ui('amount-2').fill(formatEther(gap));
      await ui('candidates-2').click();
      await ui('person-1')
        .getByRole('button', { name: /Test链群主/ })
        .click();
      await expect(ui('person-1')).toContainText(statement);
      await expect(ui('person-1')).toContainText('参选轮次第 ' + round + ' 轮');
      await ui('person-6').getByRole('button', { name: '近五轮履约' }).click();
      await expect(ui('person-6')).toContainText('指定票来源');
      await expect(ui('person-6')).toContainText('#5' + expectedNumber(leader) + ' 票');
      for (const id of [6, 1])
        await ui('person-' + id)
          .getByRole('button', { name: '对比' })
          .click();
      const table = ui('comparison');
      await expect(table).toContainText('下期已当选行动数');
      let wins = 0;
      let pending = 0n;
      for (const id of [1n, 2n]) {
        const [prior] = await read<bigint[]>(
          group,
          'verifierElectionByRound',
          token,
          round - 1n,
          id,
        );
        if (prior === 6n) wins++;
        const verify = [token, round - 2n, id];
        const [winner, , status] = await read<[bigint, bigint, number]>(
          group,
          'verifierElectionByRound',
          ...verify,
        );
        if (winner === 6n && status === 2) {
          const [groups] = await read<[bigint[], bigint]>(
            group,
            'verificationGroupIdsByActionId',
            ...verify,
            0n,
            200n,
            false,
          );
          for (const groupId of groups) {
            const [, count] = await read<[bigint[], bigint]>(
              'GroupJoin',
              'memberIdsByGroupId',
              ...verify,
              groupId,
              0n,
              0n,
              false,
            );
            pending += count - (await read(group, 'verifiedMemberCount', ...verify, groupId));
          }
        }
      }
      const metrics = (name: string) =>
        table.getByRole('row').filter({ hasText: name }).getByRole('cell');
      let due = 0,
        done = 0;
      for (let n = round - 1n; n >= round - 5n; n--) {
        const [winner, , status] = await read<[bigint, bigint, number]>(
          group,
          'verifierElectionByRound',
          token,
          n,
          action,
        );
        if (winner !== 6n || (status !== 3 && status !== 5)) continue;
        due++;
        if (status === 3) done++;
      }
      await expect(metrics('指定票')).toHaveText([expectedNumber(leader), '0']);
      await expect(metrics('近五轮履约')).toHaveText([
        due ? done + ' / ' + due : '暂无到期职责',
        '暂无到期职责',
      ]);
      await expect(metrics('本社区当前待验人数')).toHaveText([String(pending), '0']);
      await expect(metrics('下期已当选行动数')).toHaveText([String(wins), '0']);
      await expect(metrics('参选说明').last()).toHaveText(statement);
      const remaining = page.getByTestId('overview-remaining');
      const before = Number((await remaining.innerText()).replaceAll(',', ''));
      await rpc('anvil_mine', '0x1');
      await expect(remaining).toHaveText(String(before - 1));
      await expect(metrics('参选说明').last()).toHaveText(statement);
      await checkWidth(page);
      await table.scrollIntoViewIfNeeded();
      await test
        .info()
        .attach('comparison.png', { body: await page.screenshot(), contentType: 'image/png' });
      await ui('assign-2-1').click();
      await expect(ui('amount-2')).toHaveValue(formatEther(gap));
      await expect(ui('row-2')).toContainText('同票，原领先者保持领先');
      await ui('amount-2').fill(formatEther(gap + 1n));
      await expect(ui('row-2')).toContainText(expectedNumber(leader + 1n) + '暂时领先');
      await ui('projected-2')
        .getByRole('button', { name: /完整数值/ })
        .click();
      const preview = page.getByRole('dialog', { name: '完整数值' });
      await expect(preview.locator('b')).toHaveText(formatEther(leader + 1n));
      await preview.getByRole('button', { name: '关闭' }).click();
      await ui('amount-2').fill(formatEther(nomination));
      await ui('send').click();
      await expect(ui('success')).toHaveText('投票成功');
      expect((await latest(page)).events(group, 'VerifierVoteRecorded')).toEqual([
        { ...base, voterId: 5n, round, voteAmountAdded: nomination, voteAmountTotal: nomination },
      ]);
    });
    await test.step('退选后保留票数，结清前不能恢复，结清后无权重新报名但可恢复', async () => {
      await page.getByRole('button', { name: '返回', exact: true }).click();
      await expect(ui('batch')).toBeVisible();
      await open('owner');
      await ui('exit-2').click();
      expect(
        await confirmed('exitVerifierCandidate', 'VerifierCandidateExited', '退出参选'),
      ).toEqual([{ ...base, round }]);
      await close();
      await ui('candidates-2').click();
      await expect(ui('person-1')).toContainText('已退出 · 已有票保留');
      await expect(ui('person-1')).toContainText('12 票');
      expect(await roster()).toEqual([false, statement]);
      expect(await amounts()).toEqual([leader, nomination]);
      expect(
        await rejected(group, 'resumeVerifierCandidate', key, 'VerifierStakeUnsettled', sender),
      ).toEqual([verifier]);
      expect(
        await rejected(
          'Vote',
          'vote',
          [token, 5n, [action], [unit], [numberToHex(verifier, { size: 32 })], round],
          'VerifierNotCandidate',
        ),
      ).toEqual([verifier]);
      await page.getByRole('link', { name: '报名参选' }).click();
      await ui('withdraw-2').click();
      expect(
        await confirmed('withdrawVerifierStake', 'VerifierStakeWithdrawn', '结清质押'),
      ).toEqual([
        {
          ...base,
          round,
          stakeStartRound: round,
          refundedAmount: deposit,
          burnedAmount: 0n,
          failedRounds: [],
        },
      ]);
      await expect(ui('resume-2')).toBeVisible();
      expect(await balance()).toBe(funds);
      expect(
        await rejected(
          group,
          'joinVerifierCandidate',
          [...key, statement],
          'VerifierCandidateHasVotes',
          sender,
        ),
      ).toEqual([verifier, round]);
      await ui('resume-2').click();
      expect(
        await confirmed('resumeVerifierCandidate', 'VerifierCandidateResumed', '恢复参选'),
      ).toEqual([{ ...base, round }]);
      await close();
      await ui('candidates-2').click();
      await expect(ui('person-1')).toContainText('接票中');
      await dialog.getByRole('button', { name: '关闭' }).click();
      expect(await roster()).toEqual([true, statement]);
      expect(await amounts()).toEqual([leader, nomination]);
      expect(await balance()).toBe(funds - deposit);
      await page.getByRole('button', { name: '返回', exact: true }).click();
    });
    await test.step('切到下一轮推举原行动，历史只读，上轮说明和当选结果可复查', async () => {
      await nextRound(page, round);
      await select(page, 'governor');
      await ui('endorse').click();
      await ui('row-2').locator('.ov-row').click();
      await expect(ui('submit-2')).toBeVisible();
      await expect(ui('row-2')).not.toContainText('公共验证者选举');
      await ui('submit-2').click();
      await expect(ui('success')).toHaveText('已推举提案 #2');
      await expect(ui('row-2')).not.toContainText('公共验证者选举');
      await ui('success').locator('..').getByRole('link', { name: '投票支持 #2' }).click();
      await expect(ui('row-2')).toContainText('公共验证者选举');
      await ui('candidates-2').click();
      await ui('person-1')
        .getByRole('button', { name: /Test链群主/ })
        .click();
      await expect(ui('person-1')).toContainText(nextStatement);
      await ui('candidate-round').selectOption(String(round));
      await expect(ui('person-6')).toContainText('当选身份');
      await expect(ui('registration-2')).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: '对比' })).toHaveCount(0);
      await ui('person-1')
        .getByRole('button', { name: /Test链群主/ })
        .click();
      await expect(ui('person-1')).toContainText(statement);
      await expect(ui('person-1')).toContainText('#512 票');
      expect(await read(group, 'verifierElectionByRound', token, round, action)).toEqual([
        6n,
        leader,
        2,
      ]);
      await checkWidth(page);
    });
  }));

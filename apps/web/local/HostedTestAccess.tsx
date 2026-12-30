import { FlaskConical } from 'lucide-react';
import { useState } from 'react';
import { deployment } from '../../../packages/chain/deployment';
import type { Lang } from '../copy';
import { isHostedDev, verifyTestAccess } from './testAccess';

const wording = {
  zh: {
    enable: '启用本机测试',
    checking: '正在核对节点和身份…',
    note: '六个测试账户可直接发交易和控制阶段。刷新后退出。',
    failed: '请允许本地网络访问，确认本机已启动对应版本的六角色场景后重试。',
  },
  en: {
    enable: 'Enable local testing',
    checking: 'Checking node and identities…',
    note: 'Six test accounts can send transactions and control phases. Reload to exit.',
    failed: 'Allow local network access and start the matching six-role scenario, then retry.',
  },
};

export default function HostedTestAccess({
  lang,
  enable,
}: {
  lang: Lang;
  enable: (instance: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!isHostedDev()) return null;
  const t = wording[lang];
  async function activate() {
    setFailed(false);
    setPending(true);
    try {
      enable(await verifyTestAccess());
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button className="cta outline" onClick={activate} disabled={pending}>
        <FlaskConical size={17} />
        {pending ? t.checking : t.enable}
      </button>
      <p className="subtext wallet-network">
        {deployment.rpc}
        <br />
        {t.note}
      </p>
      {failed && (
        <p className="error-msg" role="alert">
          {t.failed}
        </p>
      )}
    </>
  );
}

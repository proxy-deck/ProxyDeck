import React, { useEffect, useState } from 'react';
import { Input, Modal, Tag, theme } from 'antd';
import { Edit3 } from 'lucide-react';
import type { ProxyGroup, ProxyNode, RoutingRule, Subscription } from '../types';
import { TargetPickerModal } from '../components/TargetPickerModal';

const LAST_RULE_TARGET_KEY = 'proxydeck:last-rule-target';

export const getLastRuleTarget = (): string => {
  try {
    return localStorage.getItem(LAST_RULE_TARGET_KEY) || '';
  } catch {
    return '';
  }
};

export const setLastRuleTarget = (target: string): void => {
  if (!target) return;
  try {
    localStorage.setItem(LAST_RULE_TARGET_KEY, target);
  } catch {
    // Ignore storage quota or access errors.
  }
};

const isTargetAvailable = (
  target: string,
  proxies: ProxyNode[],
  proxyGroups: ProxyGroup[],
  subscriptions: Subscription[]
): boolean => {
  if (!target) return false;
  if (target === 'DIRECT' || target === 'REJECT') return true;
  if (target.startsWith('sub-group:')) {
    const subId = target.slice('sub-group:'.length);
    return subscriptions.some((s) => s.id === subId);
  }
  return proxyGroups.some((g) => g.id === target) || proxies.some((p) => p.id === target);
};

const resolveDefaultRuleTarget = (
  proxies: ProxyNode[],
  proxyGroups: ProxyGroup[],
  subscriptions: Subscription[]
): string => {
  const last = getLastRuleTarget();
  if (isTargetAvailable(last, proxies, proxyGroups, subscriptions)) {
    return last;
  }
  return proxies[0]?.id || 'DIRECT';
};

const parseRuleList = (text: string): string[] =>
  Array.from(
    new Set(
      text
        .split(/[\n,，;；]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );

interface RuleModalProps {
  open: boolean;
  /** Existing rule when editing; null when creating a new rule. */
  editing?: RoutingRule | null;
  /** Optional pre-filled fields when creating a new rule (e.g. from Connections/Logs). */
  initialDraft?: Partial<RoutingRule> | null;
  proxies: ProxyNode[];
  proxyGroups: ProxyGroup[];
  subscriptions: Subscription[];
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
  onCancel: () => void;
  onSave: (rule: RoutingRule) => Promise<void>;
}

export const RuleModal: React.FC<RuleModalProps> = ({
  open,
  editing = null,
  initialDraft = null,
  proxies,
  proxyGroups,
  subscriptions,
  resolveTargetLabel,
  resolveTargetColor,
  onCancel,
  onSave,
}) => {
  const { token } = theme.useToken();
  const [formName, setFormName] = useState('');
  const [formProcessesText, setFormProcessesText] = useState('');
  const [formDestsText, setFormDestsText] = useState('*');
  const [formTarget, setFormTarget] = useState('DIRECT');
  const [formNote, setFormNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setFormName(editing.name || '');
      setFormProcessesText((editing.processes || []).join('\n'));
      setFormDestsText((editing.dests?.length ? editing.dests : ['*']).join('\n'));
      setFormTarget(editing.target);
      setFormNote(editing.note || '');
    } else if (initialDraft) {
      setFormName(initialDraft.name || '');
      setFormProcessesText((initialDraft.processes || []).join('\n'));
      setFormDestsText((initialDraft.dests?.length ? initialDraft.dests : ['*']).join('\n'));
      setFormTarget(
        initialDraft.target && isTargetAvailable(initialDraft.target, proxies, proxyGroups, subscriptions)
          ? initialDraft.target
          : resolveDefaultRuleTarget(proxies, proxyGroups, subscriptions)
      );
      setFormNote(initialDraft.note || '');
    } else {
      setFormName('');
      setFormProcessesText('');
      setFormDestsText('*');
      setFormTarget(resolveDefaultRuleTarget(proxies, proxyGroups, subscriptions));
      setFormNote('');
    }
    setTargetPickerOpen(false);
  }, [open, editing, initialDraft, proxies, proxyGroups, subscriptions]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const processes = parseRuleList(formProcessesText);
      const dests = parseRuleList(formDestsText);
      await onSave({
        id: editing?.id || '',
        name: formName.trim(),
        processes,
        dests: dests.length ? dests : ['*'],
        target: formTarget,
        enabled: editing ? editing.enabled : true,
        hits: editing?.hits || 0,
        note: formNote.trim(),
      });
      setLastRuleTarget(formTarget);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        title={editing ? '编辑分流规则' : '新建分流规则'}
        okText="保存规则"
        cancelText="取消"
        confirmLoading={saving}
        onCancel={onCancel}
        onOk={handleSave}
        destroyOnHidden
      >
        <div className="space-y-4 mt-3 text-xs">
          <div>
            <div className="mb-1 opacity-75">
              规则名称 <span className="opacity-60">（用于连接日志和详情展示，留空将自动生成）</span>
            </div>
            <Input
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder="例如：Claude 走香港 / 公司内网直连"
              maxLength={60}
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">
              进程名{' '}
              <span className="opacity-60">（每行一个，也可用逗号/分号分隔；留空不限，支持 *）</span>
            </div>
            <Input.TextArea
              autoSize={{ minRows: 2, maxRows: 6 }}
              value={formProcessesText}
              onChange={(e) => setFormProcessesText(e.target.value)}
              placeholder={'每行一个，例如：\nchrome.exe\nmsedge*.exe\nClaude Helper'}
              className="font-mono"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">
              访问目标{' '}
              <span className="opacity-60">（每行一个，也可用逗号/分号分隔；域名 / IP / CIDR，留空视为 *）</span>
            </div>
            <Input.TextArea
              autoSize={{ minRows: 2, maxRows: 6 }}
              value={formDestsText}
              onChange={(e) => setFormDestsText(e.target.value)}
              placeholder={'每行一个，例如：\n*.xxx.com\n*.cn\n192.168.0.0/16'}
              className="font-mono"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">代理方式 *</div>
            <button
              type="button"
              onClick={() => setTargetPickerOpen(true)}
              title="点击选择代理方式"
              className="w-full min-w-0 rounded border px-3 flex items-center justify-between gap-2 text-xs cursor-pointer hover:opacity-85 transition-opacity"
              style={{
                borderColor: token.colorBorder,
                backgroundColor: token.colorBgContainer,
                color: token.colorText,
                height: 36,
              }}
            >
              <Tag
                color={resolveTargetColor(formTarget)}
                style={{ margin: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {resolveTargetLabel(formTarget)}
              </Tag>
              <span className="inline-flex items-center gap-1 text-[11px] opacity-60 shrink-0">
                <Edit3 className="w-3 h-3" />
                点击选择
              </span>
            </button>
          </div>
          <div>
            <div className="mb-1 opacity-75">备注说明</div>
            <Input value={formNote} onChange={(e) => setFormNote(e.target.value)} placeholder="可选备注" />
          </div>
        </div>
      </Modal>

      <TargetPickerModal
        open={targetPickerOpen}
        value={formTarget}
        proxies={proxies}
        proxyGroups={proxyGroups}
        subscriptions={subscriptions}
        onSelect={(value) => {
          setFormTarget(value);
          setTargetPickerOpen(false);
        }}
        onCancel={() => setTargetPickerOpen(false)}
      />
    </>
  );
};

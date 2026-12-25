import React, { useEffect, useState } from 'react';
import { Input, Modal, Segmented, Select, Tag, Tooltip, useThemeToken } from '../components/ui';
import { Edit3 } from 'lucide-react';
import type { ProxyGraph, ProxyNode, RoutingRule, Subscription } from '../types';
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
  proxyGraphs: ProxyGraph[],
  subscriptions: Subscription[]
): boolean => {
  if (!target) return false;
  if (target === 'DIRECT' || target === 'REJECT') return true;
  if (target.startsWith('sub-group:')) {
    const subId = target.slice('sub-group:'.length);
    return subscriptions.some((s) => s.id === subId);
  }
  return proxyGraphs.some((g) => g.id === target) || proxies.some((p) => p.id === target);
};

const resolveDefaultRuleTarget = (
  proxies: ProxyNode[],
  proxyGraphs: ProxyGraph[],
  subscriptions: Subscription[]
): string => {
  const last = getLastRuleTarget();
  if (isTargetAvailable(last, proxies, proxyGraphs, subscriptions)) {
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
  proxyGraphs: ProxyGraph[];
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
  proxyGraphs,
  subscriptions,
  resolveTargetLabel,
  resolveTargetColor,
  onCancel,
  onSave,
}) => {
  const { token } = useThemeToken();
  const [formName, setFormName] = useState('');
  const [formProcessesText, setFormProcessesText] = useState('');
  const [formDestsText, setFormDestsText] = useState('*');
  const [formTarget, setFormTarget] = useState('DIRECT');
  const [formNote, setFormNote] = useState('');
  const [destMode, setDestMode] = useState<'custom' | 'subscription'>('custom');
  const [formSubId, setFormSubId] = useState('');
  const [formSubMode, setFormSubMode] = useState<'follow' | 'override'>('follow');
  const [formOverrideTarget, setFormOverrideTarget] = useState('');
  const [saving, setSaving] = useState(false);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const [pickerFor, setPickerFor] = useState<'target' | 'override'>('target');

  useEffect(() => {
    if (!open) return;
    const defaultSub = subscriptions.find((s) => (s.rules?.length || 0) > 0) || subscriptions[0];
    if (editing) {
      setFormName(editing.name || '');
      setFormProcessesText((editing.processes || []).join('\n'));
      setFormDestsText((editing.dests?.length ? editing.dests : ['*']).join('\n'));
      setFormTarget(editing.target);
      setFormNote(editing.note || '');
      if ((editing.subMode === 'follow' || editing.subMode === 'override') && editing.subscriptionId) {
        setDestMode('subscription');
        setFormSubId(editing.subscriptionId);
        setFormSubMode(editing.subMode);
        setFormOverrideTarget(editing.overrideTarget || resolveDefaultRuleTarget(proxies, proxyGraphs, subscriptions));
      } else {
        setDestMode('custom');
        setFormSubId(defaultSub?.id || '');
        setFormSubMode('follow');
        setFormOverrideTarget(resolveDefaultRuleTarget(proxies, proxyGraphs, subscriptions));
      }
    } else if (initialDraft) {
      setFormName(initialDraft.name || '');
      setFormProcessesText((initialDraft.processes || []).join('\n'));
      setFormDestsText((initialDraft.dests?.length ? initialDraft.dests : ['*']).join('\n'));
      const defTarget =
        initialDraft.target && isTargetAvailable(initialDraft.target, proxies, proxyGraphs, subscriptions)
          ? initialDraft.target
          : resolveDefaultRuleTarget(proxies, proxyGraphs, subscriptions);
      setFormTarget(defTarget);
      setFormNote(initialDraft.note || '');
      setDestMode('custom');
      setFormSubId(defaultSub?.id || '');
      setFormSubMode('follow');
      setFormOverrideTarget(defTarget);
    } else {
      const defTarget = resolveDefaultRuleTarget(proxies, proxyGraphs, subscriptions);
      setFormName('');
      setFormProcessesText('');
      setFormDestsText('*');
      setFormTarget(defTarget);
      setFormNote('');
      setDestMode('custom');
      setFormSubId(defaultSub?.id || '');
      setFormSubMode('follow');
      setFormOverrideTarget(defTarget);
    }
    setTargetPickerOpen(false);
  }, [open, editing, initialDraft, proxies, proxyGraphs, subscriptions]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const processes = parseRuleList(formProcessesText);
      const dests = parseRuleList(formDestsText);
      const isSubPolicy = destMode === 'subscription' && Boolean(formSubId);
      const payload: RoutingRule = {
        id: editing?.id || '',
        name: formName.trim(),
        processes,
        dests: isSubPolicy ? ['*'] : dests.length ? dests : ['*'],
        target: isSubPolicy ? `sub-policy:${formSubId}` : formTarget,
        enabled: editing ? editing.enabled : true,
        hits: editing?.hits || 0,
        note: formNote.trim(),
        subscriptionId: isSubPolicy ? formSubId : '',
        subMode: isSubPolicy ? formSubMode : '',
        overrideTarget: isSubPolicy && formSubMode === 'override' ? formOverrideTarget : '',
        fallbackTarget: isSubPolicy ? editing?.fallbackTarget || 'DIRECT' : '',
      };
      await onSave(payload);
      if (!isSubPolicy) {
        setLastRuleTarget(formTarget);
      }
    } catch {
      // Error already toasted by onSave; keep modal open.
    } finally {
      setSaving(false);
    }
  };

  const selectedSub = subscriptions.find((s) => s.id === formSubId);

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
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="opacity-75">
                访问目标{' '}
                {destMode === 'custom' && (
                  <span className="opacity-60">（域名 / IP / CIDR，留空视为 *）</span>
                )}
              </div>
              <Segmented
                size="small"
                value={destMode}
                onChange={(v) => setDestMode(v as 'custom' | 'subscription')}
                options={[
                  { label: '自定义目标', value: 'custom' },
                  { label: '订阅规则', value: 'subscription', disabled: subscriptions.length === 0 },
                ]}
              />
            </div>

            {destMode === 'custom' ? (
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 6 }}
                value={formDestsText}
                onChange={(e) => setFormDestsText(e.target.value)}
                placeholder={'每行一个，例如：\n*.xxx.com\n*.cn\n192.168.0.0/16'}
                className="font-mono"
              />
            ) : (
              <div>
                <Select
                  className="w-full"
                  value={formSubId || undefined}
                  onChange={setFormSubId}
                  placeholder="选择要使用的 Clash 订阅规则"
                  options={subscriptions.map((sub) => ({
                    value: sub.id,
                    label: `${sub.name}（${sub.rules?.length || 0} 条规则 · ${sub.proxyGroups?.length || 0} 个代理组）`,
                  }))}
                />
                {selectedSub && (selectedSub.rules?.length || 0) === 0 && (
                  <div className="mt-1 text-[11px]" style={{ color: token.colorWarning }}>
                    该订阅暂无 Clash 规则，请先在代理池更新订阅或确认其为 Clash YAML 格式。
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="opacity-75">出站策略 *</div>

            {destMode === 'custom' ? (
              <Tooltip title="点击选择代理方式">
                <button
                  type="button"
                  onClick={() => {
                    setPickerFor('target');
                    setTargetPickerOpen(true);
                  }}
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
              </Tooltip>
            ) : (
              <div
                className="rounded border p-3 space-y-2.5"
                style={{ borderColor: token.colorBorderSecondary, backgroundColor: token.colorFillQuaternary }}
              >
                <div className="flex flex-col gap-2">
                  {[
                    { value: 'follow', label: '使用订阅规则里的代理组策略（原样执行）' },
                    { value: 'override', label: '手动指定出站策略（保留 DIRECT / REJECT，其余统一走指定代理）' },
                  ].map((opt) => (
                    <label
                      key={opt.value}
                      className="inline-flex items-center gap-2 text-xs cursor-pointer select-none"
                    >
                      <input
                        type="radio"
                        name="formSubMode"
                        value={opt.value}
                        checked={formSubMode === opt.value}
                        onChange={() => setFormSubMode(opt.value as 'follow' | 'override')}
                        className="accent-[var(--primary)] cursor-pointer"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>

                {formSubMode === 'override' && (
                  <Tooltip title="点击选择出站策略">
                    <button
                      type="button"
                      onClick={() => {
                        setPickerFor('override');
                        setTargetPickerOpen(true);
                      }}
                      className="w-full min-w-0 rounded border px-3 flex items-center justify-between gap-2 text-xs cursor-pointer hover:opacity-85 transition-opacity"
                      style={{
                        borderColor: token.colorBorder,
                        backgroundColor: token.colorBgContainer,
                        color: token.colorText,
                        height: 36,
                      }}
                    >
                      <Tag
                        color={resolveTargetColor(formOverrideTarget)}
                        style={{ margin: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {resolveTargetLabel(formOverrideTarget)}
                      </Tag>
                      <span className="inline-flex items-center gap-1 text-[11px] opacity-60 shrink-0">
                        <Edit3 className="w-3 h-3" />
                        点击选择
                      </span>
                    </button>
                  </Tooltip>
                )}
              </div>
            )}
          </div>
          <div>
            <div className="mb-1 opacity-75">备注说明</div>
            <Input value={formNote} onChange={(e) => setFormNote(e.target.value)} placeholder="可选备注" />
          </div>
        </div>
      </Modal>

      <TargetPickerModal
        open={targetPickerOpen}
        value={pickerFor === 'override' ? formOverrideTarget : formTarget}
        proxies={proxies}
        proxyGraphs={proxyGraphs}
        subscriptions={subscriptions}
        onSelect={(value) => {
          if (pickerFor === 'override') {
            setFormOverrideTarget(value);
          } else {
            setFormTarget(value);
          }
          setTargetPickerOpen(false);
        }}
        onCancel={() => setTargetPickerOpen(false)}
      />
    </>
  );
};

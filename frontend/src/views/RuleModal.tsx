import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Input, Modal, Segmented, Select, useThemeToken } from '../components/ui';
import { ArrowRight, Ban, Globe, Layers, Lock, Sparkles, Zap } from 'lucide-react';
import type { ProxyGraph, ProxyNode, RoutingRule, Subscription } from '../types';
import { isCatchAllRule } from '../utils/format';
import { TargetPickerModal, TargetPickerTrigger } from '../components/TargetPickerModal';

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

const formatInitialDests = (dests?: string[]): string => {
  if (!dests || dests.length === 0) return '';
  if (dests.length === 1 && dests[0].trim() === '*') return '';
  return dests.join('\n');
};

const TARGET_DOT_COLORS: Record<string, string> = {
  green: 'bg-emerald-500',
  red: 'bg-rose-500',
  purple: 'bg-purple-500',
  cyan: 'bg-cyan-500',
  geekblue: 'bg-indigo-500',
  blue: 'bg-blue-500',
};

const summarizeItems = (items: string[], emptyLabel: string, unit: string): string => {
  if (items.length === 0) return emptyLabel;
  if (items.length === 1) return items[0];
  return `${items[0]} 等 ${items.length} ${unit}`;
};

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
  const [formDestsText, setFormDestsText] = useState('');
  const [formTarget, setFormTarget] = useState('DIRECT');
  const [formNote, setFormNote] = useState('');
  const [destMode, setDestMode] = useState<'custom' | 'subscription'>('custom');
  const [formSubId, setFormSubId] = useState('');
  const [formSubMode, setFormSubMode] = useState<'follow' | 'override'>('follow');
  const [formOverrideTarget, setFormOverrideTarget] = useState('');
  const [saving, setSaving] = useState(false);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const [pickerFor, setPickerFor] = useState<'target' | 'override'>('target');

  const isCatchAll = Boolean(editing && isCatchAllRule(editing));

  const latestRef = useRef({ proxies, proxyGraphs, subscriptions });
  latestRef.current = { proxies, proxyGraphs, subscriptions };

  useEffect(() => {
    if (!open) return;
    const { proxies: curProxies, proxyGraphs: curGraphs, subscriptions: curSubs } = latestRef.current;
    const defaultSub = curSubs.find((s) => (s.rules?.length || 0) > 0) || curSubs[0];
    if (editing) {
      setFormName(editing.name || '');
      setFormProcessesText(isCatchAll ? '' : (editing.processes || []).join('\n'));
      setFormDestsText(isCatchAll ? '*' : formatInitialDests(editing.dests));
      const initialFixedTarget =
        editing.target && !editing.target.startsWith('sub-policy:')
          ? editing.target
          : resolveDefaultRuleTarget(curProxies, curGraphs, curSubs);
      setFormTarget(initialFixedTarget);
      setFormNote(editing.note || '');
      if ((editing.subMode === 'follow' || editing.subMode === 'override') && editing.subscriptionId) {
        setDestMode('subscription');
        setFormSubId(editing.subscriptionId);
        setFormSubMode(editing.subMode);
        setFormOverrideTarget(editing.overrideTarget || resolveDefaultRuleTarget(curProxies, curGraphs, curSubs));
      } else {
        setDestMode('custom');
        setFormSubId(defaultSub?.id || '');
        setFormSubMode('follow');
        setFormOverrideTarget(resolveDefaultRuleTarget(curProxies, curGraphs, curSubs));
      }
    } else if (initialDraft) {
      setFormName(initialDraft.name || '');
      setFormProcessesText((initialDraft.processes || []).join('\n'));
      setFormDestsText((initialDraft.dests || []).join('\n'));
      const defTarget =
        initialDraft.target && isTargetAvailable(initialDraft.target, curProxies, curGraphs, curSubs)
          ? initialDraft.target
          : resolveDefaultRuleTarget(curProxies, curGraphs, curSubs);
      setFormTarget(defTarget);
      setFormNote(initialDraft.note || '');
      setDestMode('custom');
      setFormSubId(defaultSub?.id || '');
      setFormSubMode('follow');
      setFormOverrideTarget(defTarget);
    } else {
      const defTarget = resolveDefaultRuleTarget(curProxies, curGraphs, curSubs);
      setFormName('');
      setFormProcessesText('');
      setFormDestsText('');
      setFormTarget(defTarget);
      setFormNote('');
      setDestMode('custom');
      setFormSubId(defaultSub?.id || '');
      setFormSubMode('follow');
      setFormOverrideTarget(defTarget);
    }
    setTargetPickerOpen(false);
  }, [open, editing, initialDraft, isCatchAll]);

  const parsedProcesses = useMemo(() => parseRuleList(formProcessesText), [formProcessesText]);
  const parsedDests = useMemo(() => parseRuleList(formDestsText), [formDestsText]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const processes = isCatchAll ? [] : parsedProcesses;
      const dests = isCatchAll ? ['*'] : parsedDests;
      const isSubPolicy = destMode === 'subscription' && Boolean(formSubId);
      const payload: RoutingRule = {
        id: editing?.id || '',
        name: formName.trim(),
        processes,
        dests: isCatchAll || isSubPolicy ? ['*'] : dests.length ? dests : ['*'],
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
  const hasSpecificProcess = parsedProcesses.some((p) => p !== '*');
  const hasSpecificDest = parsedDests.some((d) => d !== '*');
  const isEmptyCustomMatcher = !isCatchAll && destMode === 'custom' && !hasSpecificProcess && !hasSpecificDest;
  const saveDisabled = isEmptyCustomMatcher || (destMode === 'subscription' && !formSubId);
  const activeTargetId =
    destMode === 'subscription' && formSubMode === 'override' ? formOverrideTarget : formTarget;
  const activeTargetDot = TARGET_DOT_COLORS[resolveTargetColor(activeTargetId)] || TARGET_DOT_COLORS.blue;

  const statusBadgeClass = (active: boolean) =>
    active ? 'text-[11px] text-[var(--primary)] font-medium' : 'text-[11px] opacity-55';

  return (
    <>
      <Modal
        open={open}
        width={560}
        title={isCatchAll ? '编辑默认兜底规则' : editing ? '编辑分流规则' : '新建分流规则'}
        okText="保存规则"
        cancelText="取消"
        confirmLoading={saving}
        okButtonProps={{ disabled: saveDisabled }}
        onCancel={onCancel}
        onOk={handleSave}
        destroyOnHidden
        styles={{ body: { paddingTop: 20, paddingBottom: 20 } }}
      >
        <div className="space-y-5 text-xs">
          {/* A. Catch-All Info Banner */}
          {isCatchAll && (
            <div
              className="rounded-md px-3 py-2 flex items-start gap-2.5"
              style={{ backgroundColor: token.colorFillAlter }}
            >
              <Lock className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-60" />
              <div className="text-[11.5px] leading-relaxed opacity-80">
                默认兜底规则会匹配所有未被上方规则命中的流量。匹配条件固定为「全部进程 + 全部目标」，可指定固定出站或使用 Clash 订阅规则集兜底。
              </div>
            </div>
          )}

          {/* B. Step 1 — 适用进程 */}
          {!isCatchAll && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-4 h-4 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] text-[10px] font-bold inline-flex items-center justify-center shrink-0">
                    1
                  </span>
                  <span className="font-semibold text-[12.5px]">适用进程</span>
                </div>
                <span className={statusBadgeClass(parsedProcesses.length > 0)}>
                  {parsedProcesses.length === 0 ? '不限进程' : `已填 ${parsedProcesses.length} 个`}
                </span>
              </div>
              <Input.TextArea
                autoSize={{ minRows: 3, maxRows: 6 }}
                value={formProcessesText}
                onChange={(e) => setFormProcessesText(e.target.value)}
                placeholder={'留空匹配全部进程；每行一个，支持 * 通配，例如：\nchrome.exe\nClaude Helper'}
                className="font-mono"
              />
            </section>
          )}

          {/* C. Step 2 — 访问目标与出站 */}
          <section
            className="border-t pt-4 space-y-3.5"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-4 h-4 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] text-[10px] font-bold inline-flex items-center justify-center shrink-0">
                  {isCatchAll ? '1' : '2'}
                </span>
                <span className="font-semibold text-[12.5px]">
                  {isCatchAll ? '兜底出站策略' : '访问目标与出站'}
                </span>
              </div>

              {isCatchAll && destMode === 'custom' ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setFormTarget('DIRECT')}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border-0 transition-colors cursor-pointer ${
                      formTarget === 'DIRECT'
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium'
                        : 'bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--fill-secondary)] hover:text-emerald-600 dark:hover:text-emerald-400'
                    }`}
                  >
                    <Zap className="w-3 h-3" />
                    直连
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormTarget('REJECT')}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border-0 transition-colors cursor-pointer ${
                      formTarget === 'REJECT'
                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400 font-medium'
                        : 'bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--fill-secondary)] hover:text-rose-600 dark:hover:text-rose-400'
                    }`}
                  >
                    <Ban className="w-3 h-3" />
                    阻断
                  </button>
                </div>
              ) : (
                <span className="text-[11px] opacity-55">
                  {destMode === 'custom' ? '留空匹配全部目标' : '按订阅规则自动分流'}
                </span>
              )}
            </div>

            <Segmented
              block
              value={destMode}
              onChange={(v) => setDestMode(v as 'custom' | 'subscription')}
              options={[
                { label: isCatchAll ? '固定出站' : '自定义目标', value: 'custom' },
                {
                  label: subscriptions.length === 0 ? '订阅规则集（暂无订阅）' : '订阅规则集',
                  value: 'subscription',
                  disabled: subscriptions.length === 0,
                },
              ]}
            />

            {isCatchAll && destMode === 'custom' ? (
              <TargetPickerTrigger
                label={resolveTargetLabel(formTarget)}
                color={resolveTargetColor(formTarget)}
                tooltip="点击切换代理方式"
                onClick={() => {
                  setPickerFor('target');
                  setTargetPickerOpen(true);
                }}
              />
            ) : destMode === 'custom' ? (
              <>
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-medium opacity-85">
                      <Globe className="w-3.5 h-3.5 opacity-65" />
                      访问目标
                    </span>
                    <span className={statusBadgeClass(parsedDests.length > 0)}>
                      {parsedDests.length === 0 ? '全部目标 (*)' : `已填 ${parsedDests.length} 项`}
                    </span>
                  </div>
                  <Input.TextArea
                    autoSize={{ minRows: 4, maxRows: 7 }}
                    value={formDestsText}
                    onChange={(e) => setFormDestsText(e.target.value)}
                    placeholder={'留空匹配全部目标；支持域名 / IP / CIDR，每行一个：\n*.anthropic.com\n*.cn\n192.168.0.0/16'}
                    className="font-mono"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium opacity-85">出站策略</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setFormTarget('DIRECT')}
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border-0 transition-colors cursor-pointer ${
                          formTarget === 'DIRECT'
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium'
                            : 'bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--fill-secondary)] hover:text-emerald-600 dark:hover:text-emerald-400'
                        }`}
                      >
                        <Zap className="w-3 h-3" />
                        直连
                      </button>
                      <button
                        type="button"
                        onClick={() => setFormTarget('REJECT')}
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border-0 transition-colors cursor-pointer ${
                          formTarget === 'REJECT'
                            ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400 font-medium'
                            : 'bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--fill-secondary)] hover:text-rose-600 dark:hover:text-rose-400'
                        }`}
                      >
                        <Ban className="w-3 h-3" />
                        阻断
                      </button>
                    </div>
                  </div>
                  <TargetPickerTrigger
                    label={resolveTargetLabel(formTarget)}
                    color={resolveTargetColor(formTarget)}
                    tooltip="点击切换代理方式"
                    onClick={() => {
                      setPickerFor('target');
                      setTargetPickerOpen(true);
                    }}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-medium opacity-85">
                      <Layers className="w-3.5 h-3.5 opacity-65" />
                      订阅规则集
                    </span>
                    {selectedSub && (
                      <span className={statusBadgeClass((selectedSub.rules?.length || 0) > 0)}>
                        {selectedSub.rules?.length || 0} 条规则
                      </span>
                    )}
                  </div>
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
                    <div className="pt-0.5 text-[11px]" style={{ color: token.colorWarning }}>
                      该订阅暂无 Clash 规则，请先在代理池更新订阅或确认其为 Clash YAML 格式。
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="font-medium opacity-85">出站策略</div>
                  <div className="space-y-1.5">
                    <button
                      type="button"
                      onClick={() => setFormSubMode('follow')}
                      className="w-full text-left rounded-md px-2 py-2 flex items-start gap-2.5 border-0 bg-transparent hover:bg-[var(--fill-secondary)]/60 transition-colors cursor-pointer"
                    >
                      <span
                        className={`mt-0.5 w-3.5 h-3.5 rounded-full border inline-flex items-center justify-center shrink-0 ${
                          formSubMode === 'follow' ? 'border-[var(--primary)]' : 'border-[var(--border)]'
                        }`}
                      >
                        {formSubMode === 'follow' && <span className="w-1.5 h-1.5 rounded-full bg-[var(--primary)]" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block font-medium text-[12px] leading-snug">跟随订阅策略</span>
                        <span className="block text-[11px] opacity-60 mt-0.5">原样执行订阅规则中的代理组、直连与阻断</span>
                      </span>
                    </button>

                    <div>
                      <button
                        type="button"
                        onClick={() => setFormSubMode('override')}
                        className="w-full text-left rounded-md px-2 py-2 flex items-start gap-2.5 border-0 bg-transparent hover:bg-[var(--fill-secondary)]/60 transition-colors cursor-pointer"
                      >
                        <span
                          className={`mt-0.5 w-3.5 h-3.5 rounded-full border inline-flex items-center justify-center shrink-0 ${
                            formSubMode === 'override' ? 'border-[var(--primary)]' : 'border-[var(--border)]'
                          }`}
                        >
                          {formSubMode === 'override' && <span className="w-1.5 h-1.5 rounded-full bg-[var(--primary)]" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block font-medium text-[12px] leading-snug">统一指定代理</span>
                          <span className="block text-[11px] opacity-60 mt-0.5">
                            保留订阅中的 DIRECT / REJECT，其余流量走下方指定代理
                          </span>
                        </span>
                      </button>
                      {formSubMode === 'override' && (
                        <div className="pl-6 pt-1.5 pb-1 pr-1">
                          <TargetPickerTrigger
                            label={resolveTargetLabel(formOverrideTarget)}
                            color={resolveTargetColor(formOverrideTarget)}
                            tooltip="点击切换出站策略"
                            onClick={() => {
                              setPickerFor('override');
                              setTargetPickerOpen(true);
                            }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>

          {/* E. Live Rule Summary Preview */}
          {isEmptyCustomMatcher ? (
            <div
              className="rounded-md px-3.5 py-2.5 text-[11px] leading-snug"
              style={{ backgroundColor: token.colorFillAlter, color: token.colorWarning }}
            >
              请至少填写「适用进程」或「访问目标」中的一项；如需修改全量兜底策略，请直接编辑底部的「默认规则」。
            </div>
          ) : (
            <div
              className="rounded-md px-3.5 py-2.5 flex flex-wrap items-center gap-1.5 text-[11px] leading-snug"
              style={{ backgroundColor: token.colorFillAlter }}
            >
              <span className="inline-flex items-center gap-1 text-[10.5px] opacity-55 mr-0.5 shrink-0">
                <Sparkles className="w-3 h-3" />
                效果预览
              </span>
              {isCatchAll ? (
                destMode === 'custom' ? (
                  <>
                    <span className="font-medium">未命中上方规则的流量</span>
                    <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                      {resolveTargetLabel(formTarget)}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-medium">未命中上方规则的流量</span>
                    <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                    <span className="opacity-65">命中</span>
                    <span className="font-medium max-w-[160px] truncate">
                      「{selectedSub?.name || '未选择订阅'}」
                    </span>
                    <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                    {formSubMode === 'follow' ? (
                      <span className="font-medium">按订阅策略分流</span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <span>统一走</span>
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                        <span className="max-w-[120px] truncate">{resolveTargetLabel(formOverrideTarget)}</span>
                        <span className="opacity-60 font-normal">（保留直连/阻断）</span>
                      </span>
                    )}
                  </>
                )
              ) : destMode === 'custom' ? (
                <>
                  <span className="opacity-65">当</span>
                  <span className="font-mono font-medium max-w-[160px] truncate">
                    {summarizeItems(parsedProcesses, '全部进程', '个')}
                  </span>
                  <span className="opacity-65">访问</span>
                  <span className="font-mono font-medium max-w-[180px] truncate">
                    {summarizeItems(parsedDests, '全部目标', '项')}
                  </span>
                  <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                  <span className="inline-flex items-center gap-1.5 font-medium max-w-[180px] truncate">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                    <span className="truncate">{resolveTargetLabel(formTarget)}</span>
                  </span>
                </>
              ) : (
                <>
                  <span className="opacity-65">当</span>
                  <span className="font-mono font-medium max-w-[140px] truncate">
                    {summarizeItems(parsedProcesses, '全部进程', '个')}
                  </span>
                  <span className="opacity-65">命中</span>
                  <span className="font-medium max-w-[160px] truncate">
                    「{selectedSub?.name || '未选择订阅'}」
                  </span>
                  <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                  {formSubMode === 'follow' ? (
                    <span className="font-medium">按订阅策略分流</span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span>统一走</span>
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                      <span className="max-w-[120px] truncate">{resolveTargetLabel(formOverrideTarget)}</span>
                      <span className="opacity-60 font-normal">（保留直连/阻断）</span>
                    </span>
                  )}
                </>
              )}
            </div>
          )}

          {/* F. Optional Metadata */}
          <div
            className="border-t pt-4 grid grid-cols-2 gap-3.5"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <div>
              <div className="mb-1.5 opacity-75">
                规则名称 <span className="opacity-55">（可选，留空自动生成）</span>
              </div>
              <Input
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="例如：Claude 走香港"
                maxLength={60}
              />
            </div>
            <div>
              <div className="mb-1.5 opacity-75">
                备注说明 <span className="opacity-55">（可选）</span>
              </div>
              <Input
                value={formNote}
                onChange={(e) => setFormNote(e.target.value)}
                placeholder="例如：仅工作用"
              />
            </div>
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

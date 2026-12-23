import React, { useEffect, useMemo, useState } from 'react';
import { Button, Card, Empty, Input, Modal, Popconfirm, Select, Switch, Tag, Tooltip, theme } from 'antd';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Edit3,
  GripVertical,
  Layers,
  Lock,
  Plus,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { ProxyGroup, ProxyNode, RoutingRule, RuleMatchResult, Subscription } from '../types';
import { isCatchAllRule, latencyColorClass } from '../utils/format';
import { sortRows, useTableSort } from '../utils/sort';
import { SortHeader } from '../components/SortHeader';
import { TargetPickerModal } from '../components/TargetPickerModal';

type RuleSortKey = 'priority' | 'name' | 'processes' | 'dests' | 'target' | 'hits' | 'enabled';

const getRuleName = (rule: RoutingRule): string => {
  const explicit = (rule.name || '').trim();
  if (explicit) return explicit;
  if (isCatchAllRule(rule)) return '默认规则';
  const proc = rule.processes?.find((p) => p.trim());
  if (proc) return proc.trim();
  const dest = rule.dests?.find((d) => d.trim() && d.trim() !== '*');
  if (dest) return dest.trim();
  return '未命名规则';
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

interface RulesViewProps {
  rules: RoutingRule[];
  proxies: ProxyNode[];
  proxyGroups: ProxyGroup[];
  subscriptions: Subscription[];
  activeConnCountByRule: Record<string, number>;
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
  presetRuleDraft: Partial<RoutingRule> | null;
  onClearPresetDraft: () => void;
  onSaveRule: (rule: RoutingRule) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onReorderRules: (orderedIds: string[]) => Promise<void>;
  onToggleRule: (id: string, enabled: boolean) => Promise<void>;
  onUpdateTarget: (id: string, target: string) => Promise<void>;
  onTestMatch: (process: string, domain: string) => Promise<RuleMatchResult>;
  onJumpConnections: () => void;
}

export const RulesView: React.FC<RulesViewProps> = ({
  rules,
  proxies,
  proxyGroups,
  subscriptions,
  activeConnCountByRule,
  resolveTargetLabel,
  resolveTargetColor,
  presetRuleDraft,
  onClearPresetDraft,
  onSaveRule,
  onDeleteRule,
  onReorderRules,
  onToggleRule,
  onUpdateTarget,
  onTestMatch,
  onJumpConnections,
}) => {
  const { token } = theme.useToken();
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState('ALL');
  const [simOpen, setSimOpen] = useState(false);
  const [testProc, setTestProc] = useState('chrome.exe');
  const [testDomain, setTestDomain] = useState('api.example.com');
  const [simResult, setSimResult] = useState<RuleMatchResult | null>(null);

  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const { sort: ruleSort, onSort: onRuleSort } = useTableSort<RuleSortKey>('priority', 'asc');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<RoutingRule | null>(null);
  const [formName, setFormName] = useState('');
  const [formProcessesText, setFormProcessesText] = useState('');
  const [formDestsText, setFormDestsText] = useState('*');
  const [formTarget, setFormTarget] = useState('DIRECT');
  const [formNote, setFormNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const [targetPickerMode, setTargetPickerMode] = useState<'form' | 'table'>('form');
  const [targetPickerRuleId, setTargetPickerRuleId] = useState<string | null>(null);

  // Open modal when redirected from Connections or Logs with a preset draft.
  useEffect(() => {
    if (presetRuleDraft) {
      setEditing(null);
      setFormName(presetRuleDraft.name || '');
      setFormProcessesText((presetRuleDraft.processes || []).join('\n'));
      setFormDestsText((presetRuleDraft.dests?.length ? presetRuleDraft.dests : ['*']).join('\n'));
      setFormTarget(presetRuleDraft.target || proxies[0]?.id || 'DIRECT');
      setFormNote(presetRuleDraft.note || '');
      setModalOpen(true);
      onClearPresetDraft();
    }
  }, [presetRuleDraft, proxies, onClearPresetDraft]);

  useEffect(() => {
    if (!simOpen) return;
    let cancelled = false;
    onTestMatch(testProc, testDomain)
      .then((res) => {
        if (!cancelled) setSimResult(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [simOpen, testProc, testDomain, rules, onTestMatch]);

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rules.filter((r) => {
      const isDirect = r.target === 'DIRECT' || r.target === 'REJECT';
      const isSub = r.target.startsWith('sub-group:');
      const isGroup = proxyGroups.some((g) => g.id === r.target);
      const okMode =
        modeFilter === 'ALL' ||
        (modeFilter === 'DIRECT' && isDirect) ||
        (modeFilter === 'SUB' && isSub) ||
        (modeFilter === 'GROUP' && isGroup) ||
        (modeFilter === 'NODE' && !isDirect && !isSub && !isGroup);
      const okQ =
        !q ||
        getRuleName(r).toLowerCase().includes(q) ||
        r.processes.some((p) => p.toLowerCase().includes(q)) ||
        r.dests.some((d) => d.toLowerCase().includes(q)) ||
        (r.note || '').toLowerCase().includes(q) ||
        resolveTargetLabel(r.target).toLowerCase().includes(q);
      return okMode && okQ;
    });
  }, [rules, modeFilter, search, proxyGroups, resolveTargetLabel]);

  const rulePriority = useMemo(() => {
    const map = new Map<string, number>();
    rules.forEach((r, idx) => map.set(r.id, idx));
    return map;
  }, [rules]);

  const sortedRules = useMemo(
    () =>
      sortRows<RoutingRule, RuleSortKey>(
        filteredRules,
        ruleSort,
        (r, key) => {
          switch (key) {
            case 'priority':
              return rulePriority.get(r.id) ?? 0;
            case 'name':
              return getRuleName(r);
            case 'processes':
              return r.processes.join(',');
            case 'dests':
              return `${r.dests.join(',')} ${r.note || ''}`;
            case 'target':
              return resolveTargetLabel(r.target);
            case 'hits':
              return r.hits || 0;
            case 'enabled':
              return r.enabled ? 1 : 0;
          }
        },
        (a, b) => (rulePriority.get(a.id) ?? 0) - (rulePriority.get(b.id) ?? 0)
      ),
    [filteredRules, ruleSort, rulePriority, resolveTargetLabel]
  );

  const canDrag =
    search.trim() === '' &&
    modeFilter === 'ALL' &&
    ruleSort.key === 'priority' &&
    ruleSort.dir === 'asc';

  const openTableTargetPicker = (rule: RoutingRule) => {
    setTargetPickerMode('table');
    setTargetPickerRuleId(rule.id);
    setTargetPickerOpen(true);
  };

  const openFormTargetPicker = () => {
    setTargetPickerMode('form');
    setTargetPickerRuleId(null);
    setTargetPickerOpen(true);
  };

  const handleTargetPickerSelect = (value: string) => {
    if (targetPickerMode === 'table' && targetPickerRuleId) {
      void onUpdateTarget(targetPickerRuleId, value);
    } else {
      setFormTarget(value);
    }
    setTargetPickerOpen(false);
  };

  const pickerCurrentValue =
    targetPickerMode === 'table' && targetPickerRuleId
      ? rules.find((r) => r.id === targetPickerRuleId)?.target || 'DIRECT'
      : formTarget;

  const moveRule = async (idx: number, dir: number) => {
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= rules.length) return;
    if (isCatchAllRule(rules[idx]) || isCatchAllRule(rules[targetIdx])) return;
    const copy = [...rules];
    const [item] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, item);
    await onReorderRules(copy.map((r) => r.id));
  };

  const handleDrop = async (targetRule: RoutingRule) => {
    const sourceId = dragId;
    setDragId(null);
    setDragOverId(null);
    if (!sourceId || isCatchAllRule(targetRule) || sourceId === targetRule.id) return;
    const catchAll = rules.filter((r) => isCatchAllRule(r));
    const normal = rules.filter((r) => !isCatchAllRule(r));
    const fromIdx = normal.findIndex((r) => r.id === sourceId);
    const toIdx = normal.findIndex((r) => r.id === targetRule.id);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = normal.splice(fromIdx, 1);
    normal.splice(toIdx, 0, moved);
    await onReorderRules([...normal, ...catchAll].map((r) => r.id));
  };

  const openNew = () => {
    setEditing(null);
    setFormName('');
    setFormProcessesText('');
    setFormDestsText('*');
    setFormTarget(proxies[0]?.id || 'DIRECT');
    setFormNote('');
    setModalOpen(true);
  };

  const openEdit = (r: RoutingRule) => {
    setEditing(r);
    setFormName(r.name || '');
    setFormProcessesText((r.processes || []).join('\n'));
    setFormDestsText((r.dests?.length ? r.dests : ['*']).join('\n'));
    setFormTarget(r.target);
    setFormNote(r.note || '');
    setModalOpen(true);
  };

  const handleSaveModal = async () => {
    setSaving(true);
    try {
      const processes = parseRuleList(formProcessesText);
      const dests = parseRuleList(formDestsText);
      await onSaveRule({
        id: editing?.id || '',
        name: formName.trim(),
        processes,
        dests: dests.length ? dests : ['*'],
        target: formTarget,
        enabled: editing ? editing.enabled : true,
        hits: editing?.hits || 0,
        note: formNote.trim(),
      });
      setModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            分流规则引擎
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            按列表从上到下匹配：进程名（留空不限，支持 *）+ 访问目标（域名 / CIDR，支持 *）→ 代理方式
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="text"
            icon={<Terminal className="w-3.5 h-3.5" />}
            onClick={() => setSimOpen((v) => !v)}
            style={
              simOpen
                ? { backgroundColor: `${token.colorPrimary}18`, color: token.colorPrimary }
                : undefined
            }
          >
            命中测试
          </Button>
          <Button type="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={openNew}>
            新建规则
          </Button>
        </div>
      </div>

      {simOpen && (
        <div
          className="rounded-[8px] border px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shrink-0"
          style={{
            backgroundColor: token.colorFillAlter,
            borderColor: token.colorBorder,
          }}
        >
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
            <div className="flex items-center gap-2 flex-1">
              <span className="text-xs opacity-70 shrink-0">进程</span>
              <Input
                size="small"
                value={testProc}
                onChange={(e) => setTestProc(e.target.value)}
                placeholder="chrome.exe"
                className="font-mono"
              />
            </div>
            <div className="flex items-center gap-2 flex-1">
              <span className="text-xs opacity-70 shrink-0">域名</span>
              <Input
                size="small"
                value={testDomain}
                onChange={(e) => setTestDomain(e.target.value)}
                placeholder="example.com"
                className="font-mono"
              />
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs shrink-0 flex-wrap">
            {simResult?.matched && simResult.rule ? (
              <>
                <span className="opacity-65">命中 #{simResult.index}：</span>
                <Tag color="purple" style={{ margin: 0 }}>
                  {simResult.rule.processes.length > 0 ? simResult.rule.processes.join(', ') : '不限进程'}
                </Tag>
                <Tag color="blue" style={{ margin: 0 }}>
                  {simResult.rule.dests.join(', ')}
                </Tag>
                <ChevronRight className="w-3.5 h-3.5 opacity-50" />
                <Tag color={resolveTargetColor(simResult.rule.target)} style={{ margin: 0 }}>
                  {resolveTargetLabel(simResult.rule.target)}
                </Tag>
              </>
            ) : (
              <Tag style={{ margin: 0 }}>未命中启用规则</Tag>
            )}
            <Button type="text" size="small" icon={<X className="w-3.5 h-3.5" />} onClick={() => setSimOpen(false)} />
          </div>
        </div>
      )}

      <Card
        className="flex-1 min-h-0 flex flex-col"
        title={
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4" style={{ color: token.colorPrimary }} />
            <span>优先级规则表（Top → Bottom）</span>
          </div>
        }
        extra={
          <div className="flex items-center gap-2 flex-nowrap shrink-0">
            <Input
              prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索进程、目标或备注..."
              allowClear
              style={{ width: 200 }}
            />
            <Select
              value={modeFilter}
              onChange={setModeFilter}
              style={{ width: 176 }}
              options={[
                { value: 'ALL', label: '全部代理方式' },
                { value: 'NODE', label: '单个代理节点' },
                { value: 'GROUP', label: '代理组 (LB / Chain)' },
                { value: 'SUB', label: '订阅规则组' },
                { value: 'DIRECT', label: '直连 / 阻断' },
              ]}
            />
          </div>
        }
        styles={{
          body: {
            padding: 0,
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          },
        }}
      >
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          <table className="w-full table-fixed text-left border-collapse text-[13px]">
            <colgroup>
              <col style={{ width: '10%' }} />
              <col style={{ width: '11.5%' }} />
              <col style={{ width: '15%' }} />
              <col style={{ width: '23.5%' }} />
              <col style={{ width: '16.5%' }} />
              <col style={{ width: '9%' }} />
              <col style={{ width: '5.5%' }} />
              <col style={{ width: '9%' }} />
            </colgroup>
            <thead className="sticky top-0 z-10" style={{ backgroundColor: token.colorBgContainer }}>
              <tr
                className="border-b text-xs font-medium"
                style={{
                  backgroundColor: token.colorFillAlter,
                  borderColor: token.colorBorderSecondary,
                  color: token.colorText,
                }}
              >
                <SortHeader column="priority" sort={ruleSort} onSort={onRuleSort} className="py-3 px-3">优先级</SortHeader>
                <SortHeader column="name" sort={ruleSort} onSort={onRuleSort} className="py-3 px-3">规则名称</SortHeader>
                <SortHeader column="processes" sort={ruleSort} onSort={onRuleSort} className="py-3 px-3">进程名</SortHeader>
                <SortHeader column="dests" sort={ruleSort} onSort={onRuleSort} className="py-3 px-3">访问目标</SortHeader>
                <SortHeader column="target" sort={ruleSort} onSort={onRuleSort} className="py-3 px-3">代理方式</SortHeader>
                <SortHeader column="hits" sort={ruleSort} onSort={onRuleSort} className="py-3 px-3 text-right">命中 / 活跃</SortHeader>
                <SortHeader column="enabled" sort={ruleSort} onSort={onRuleSort} className="py-3 px-3 text-center">启用</SortHeader>
                <th className="py-3 px-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {sortedRules.map((rule) => {
                const realIdx = rules.findIndex((r) => r.id === rule.id);
                const isCatchAll = isCatchAllRule(rule);
                const isNextCatchAll = realIdx + 1 < rules.length && isCatchAllRule(rules[realIdx + 1]);
                const isSimHit = simOpen && simResult?.rule?.id === rule.id;
                const isDragging = dragId === rule.id;
                const isDragOver = dragOverId === rule.id && !isCatchAll;
                const activeCnt = activeConnCountByRule[rule.id] || 0;

                return (
                  <tr
                    key={rule.id}
                    onDragOver={(e) => {
                      if (!dragId || isCatchAll || dragId === rule.id) return;
                      e.preventDefault();
                      if (dragOverId !== rule.id) setDragOverId(rule.id);
                    }}
                    onDrop={() => handleDrop(rule)}
                    style={{
                      borderColor: token.colorBorderSecondary,
                      borderTopColor: isDragOver ? token.colorPrimary : undefined,
                      borderTopWidth: isDragOver ? 2 : undefined,
                      backgroundColor: isSimHit
                        ? `${token.colorPrimary}16`
                        : isCatchAll
                        ? token.colorFillQuaternary
                        : 'transparent',
                      opacity: isDragging ? 0.45 : rule.enabled ? 1 : 0.55,
                    }}
                    className="border-b transition-colors h-[56px]"
                  >
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1 whitespace-nowrap">
                        {isCatchAll ? (
                          <Tooltip title="默认兜底规则固定在最底部">
                            <span className="w-4 h-4 inline-flex items-center justify-center opacity-40">
                              <Lock className="w-3 h-3" />
                            </span>
                          </Tooltip>
                        ) : (
                          <span
                            draggable={canDrag}
                            title={canDrag ? '拖拽调整优先级' : '清空搜索/筛选并恢复优先级排序后可拖拽'}
                            onDragStart={(e) => {
                              if (!canDrag) {
                                e.preventDefault();
                                return;
                              }
                              setDragId(rule.id);
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', rule.id);
                            }}
                            onDragEnd={() => {
                              setDragId(null);
                              setDragOverId(null);
                            }}
                            className={`w-4 h-4 inline-flex items-center justify-center ${
                              canDrag ? 'opacity-50 cursor-grab active:cursor-grabbing' : 'opacity-20 cursor-not-allowed'
                            }`}
                          >
                            <GripVertical className="w-3.5 h-3.5" />
                          </span>
                        )}
                        <span className="w-6 text-xs font-mono opacity-60 tabular-nums">#{realIdx + 1}</span>
                        <button
                          type="button"
                          disabled={isCatchAll || realIdx === 0}
                          onClick={() => moveRule(realIdx, -1)}
                          title={isCatchAll ? '默认兜底规则固定在底部' : '上移优先级'}
                          className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isCatchAll || realIdx === rules.length - 1 || isNextCatchAll}
                          onClick={() => moveRule(realIdx, 1)}
                          title={isCatchAll || isNextCatchAll ? '不可移动至默认兜底之下' : '下移优先级'}
                          className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 align-middle">
                      <div
                        className="text-xs font-medium truncate w-full"
                        title={getRuleName(rule)}
                      >
                        {getRuleName(rule)}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 align-middle">
                      {rule.processes?.length > 0 ? (
                        <div
                          className="font-mono text-xs truncate w-full select-text"
                          title={rule.processes.join('\n')}
                        >
                          {rule.processes.join(', ')}
                        </div>
                      ) : (
                        <span className="text-xs opacity-40">不限进程</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 align-middle">
                      <div className="flex items-center gap-1.5 min-w-0 w-full">
                        <div
                          className="font-mono text-xs truncate flex-1 min-w-0 select-text"
                          title={(rule.dests?.length ? rule.dests : ['*']).join('\n')}
                        >
                          {(rule.dests?.length ? rule.dests : ['*']).join(', ')}
                        </div>
                        {isSimHit && (
                          <Tag color="processing" style={{ margin: 0, flexShrink: 0 }}>
                            模拟命中
                          </Tag>
                        )}
                      </div>
                      {rule.note && (
                        <div
                          className="text-[11px] mt-0.5 truncate w-full"
                          style={{ color: token.colorTextSecondary }}
                          title={rule.note}
                        >
                          {rule.note}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => openTableTargetPicker(rule)}
                        title="点击选择代理方式"
                        className="max-w-full inline-flex items-center gap-1 cursor-pointer bg-transparent border-0 p-0 hover:opacity-80 transition-opacity"
                      >
                        <Tag
                          color={resolveTargetColor(rule.target)}
                          style={{
                            margin: 0,
                            maxWidth: '100%',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            cursor: 'pointer',
                          }}
                        >
                          {resolveTargetLabel(rule.target)}
                        </Tag>
                        <Edit3 className="w-3 h-3 opacity-35 shrink-0" />
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      <div className="font-mono text-xs">{(rule.hits || 0).toLocaleString()}</div>
                      {activeCnt > 0 ? (
                        <button
                          type="button"
                          onClick={onJumpConnections}
                          className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-mono text-[#389e0d] hover:underline cursor-pointer"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-[#52c41a]" />
                          {activeCnt} 活跃
                        </button>
                      ) : (
                        <div className="mt-0.5 text-[11px] font-mono opacity-40">0 活跃</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <Switch size="small" checked={rule.enabled} onChange={(c) => onToggleRule(rule.id, c)} />
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button type="text" size="small" icon={<Edit3 className="w-3.5 h-3.5" />} onClick={() => openEdit(rule)} />
                        <Popconfirm
                          title="确认删除此分流规则？"
                          disabled={isCatchAll}
                          onConfirm={() => onDeleteRule(rule.id)}
                        >
                          <Button type="text" danger size="small" disabled={isCatchAll} icon={<Trash2 className="w-3.5 h-3.5" />} />
                        </Popconfirm>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredRules.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10">
                    <Empty description="没有匹配的分流规则" />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal
        open={modalOpen}
        title={editing ? '编辑分流规则' : '新建分流规则'}
        okText="保存规则"
        cancelText="取消"
        confirmLoading={saving}
        onCancel={() => setModalOpen(false)}
        onOk={handleSaveModal}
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
              onClick={openFormTargetPicker}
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
        value={pickerCurrentValue}
        proxies={proxies}
        proxyGroups={proxyGroups}
        subscriptions={subscriptions}
        onSelect={handleTargetPickerSelect}
        onCancel={() => setTargetPickerOpen(false)}
      />
    </div>
  );
};

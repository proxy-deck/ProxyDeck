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
import { isCatchAllRule } from '../utils/format';
import { TagInput } from '../components/TagInput';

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

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<RoutingRule | null>(null);
  const [formProcesses, setFormProcesses] = useState<string[]>([]);
  const [formDests, setFormDests] = useState<string[]>(['*']);
  const [formTarget, setFormTarget] = useState('DIRECT');
  const [formNote, setFormNote] = useState('');
  const [saving, setSaving] = useState(false);

  // Open modal when redirected from Connections or Logs with a preset draft.
  useEffect(() => {
    if (presetRuleDraft) {
      setEditing(null);
      setFormProcesses(presetRuleDraft.processes || []);
      setFormDests(presetRuleDraft.dests?.length ? presetRuleDraft.dests : ['*']);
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

  const targetSelectOptions = useMemo(
    () => [
      {
        label: '基础策略',
        options: [
          { value: 'DIRECT', label: 'DIRECT · 直连' },
          { value: 'REJECT', label: 'REJECT · 阻断' },
        ],
      },
      ...(proxyGroups.length > 0
        ? [
            {
              label: '代理组（负载均衡 / Chain）',
              options: proxyGroups.map((g) => ({
                value: g.id,
                label: `${g.name} (${g.mode === 'chain' ? 'Chain' : '负载均衡'})`,
              })),
            },
          ]
        : []),
      ...(subscriptions.length > 0
        ? [
            {
              label: '订阅规则组',
              options: subscriptions.map((s) => ({
                value: `sub-group:${s.id}`,
                label: `订阅 · ${s.name} (${s.nodeCount} 节点)`,
              })),
            },
          ]
        : []),
      ...(proxies.length > 0
        ? [
            {
              label: '单个代理节点',
              options: proxies.map((p) => ({
                value: p.id,
                label: `${p.name} (${p.protocol})`,
              })),
            },
          ]
        : []),
    ],
    [proxies, proxyGroups, subscriptions]
  );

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
        r.processes.some((p) => p.toLowerCase().includes(q)) ||
        r.dests.some((d) => d.toLowerCase().includes(q)) ||
        (r.note || '').toLowerCase().includes(q) ||
        resolveTargetLabel(r.target).toLowerCase().includes(q);
      return okMode && okQ;
    });
  }, [rules, modeFilter, search, proxyGroups, resolveTargetLabel]);

  const canDrag = search.trim() === '' && modeFilter === 'ALL';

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
    setFormProcesses([]);
    setFormDests(['*']);
    setFormTarget(proxies[0]?.id || 'DIRECT');
    setFormNote('');
    setModalOpen(true);
  };

  const openEdit = (r: RoutingRule) => {
    setEditing(r);
    setFormProcesses([...r.processes]);
    setFormDests(r.dests.length ? [...r.dests] : ['*']);
    setFormTarget(r.target);
    setFormNote(r.note || '');
    setModalOpen(true);
  };

  const handleSaveModal = async () => {
    setSaving(true);
    try {
      await onSaveRule({
        id: editing?.id || '',
        processes: formProcesses,
        dests: formDests.length ? formDests : ['*'],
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
    <div className="space-y-4 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3">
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
          className="rounded-[8px] border px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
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
        styles={{ body: { padding: 0 } }}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr
                className="border-b text-xs font-medium"
                style={{
                  backgroundColor: token.colorFillAlter,
                  borderColor: token.colorBorderSecondary,
                  color: token.colorText,
                }}
              >
                <th className="py-3 px-3 w-28">优先级</th>
                <th className="py-3 px-3 w-56">进程名（留空不限）</th>
                <th className="py-3 px-3">访问目标（域名 / CIDR）</th>
                <th className="py-3 px-3 w-64">代理方式</th>
                <th className="py-3 px-3 w-28 text-right">命中 / 活跃</th>
                <th className="py-3 px-3 w-16 text-center">启用</th>
                <th className="py-3 px-4 w-24 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredRules.map((rule) => {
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
                    draggable={!isCatchAll && canDrag}
                    onDragStart={(e) => {
                      if (isCatchAll) {
                        e.preventDefault();
                        return;
                      }
                      setDragId(rule.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      if (!dragId || isCatchAll || dragId === rule.id) return;
                      e.preventDefault();
                      if (dragOverId !== rule.id) setDragOverId(rule.id);
                    }}
                    onDrop={() => handleDrop(rule)}
                    onDragEnd={() => {
                      setDragId(null);
                      setDragOverId(null);
                    }}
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
                    className="border-b transition-colors"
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
                            title="拖拽调整优先级"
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
                    <td className="py-2.5 px-3">
                      {rule.processes?.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {rule.processes.map((proc) => (
                            <Tag key={proc} color="purple" style={{ margin: 0, fontFamily: 'monospace', fontSize: 11 }}>
                              {proc}
                            </Tag>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs opacity-40">不限进程</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1 flex-wrap">
                        {(rule.dests?.length ? rule.dests : ['*']).map((d) => (
                          <Tag key={d} color="blue" style={{ margin: 0, fontFamily: 'monospace', fontSize: 11 }}>
                            {d}
                          </Tag>
                        ))}
                        {isCatchAll && <Tag style={{ margin: 0 }}>默认兜底</Tag>}
                        {isSimHit && (
                          <Tag color="processing" style={{ margin: 0 }}>
                            模拟命中
                          </Tag>
                        )}
                      </div>
                      {rule.note && (
                        <div className="text-[11px] mt-0.5" style={{ color: token.colorTextSecondary }}>
                          {rule.note}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <Select
                        size="small"
                        className="w-full"
                        value={rule.target}
                        onChange={(nextTarget) => onUpdateTarget(rule.id, nextTarget)}
                        options={targetSelectOptions}
                      />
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
                  <td colSpan={7} className="py-10">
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
              进程名 <span className="opacity-60">（可多个，回车或逗号分隔；留空不限，支持 *）</span>
            </div>
            <TagInput
              values={formProcesses}
              onChange={setFormProcesses}
              placeholder="如 chrome.exe, msedge*.exe"
              tagColor="purple"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">
              访问目标 <span className="opacity-60">（可多个，域名 / IP / CIDR，留空视为 *）</span>
            </div>
            <TagInput
              values={formDests}
              onChange={setFormDests}
              placeholder="如 *.xxx.com, *.cn, 192.168.0.0/16"
              tagColor="blue"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">代理方式 *</div>
            <Select className="w-full" value={formTarget} onChange={setFormTarget} options={targetSelectOptions} />
          </div>
          <div>
            <div className="mb-1 opacity-75">备注说明</div>
            <Input value={formNote} onChange={(e) => setFormNote(e.target.value)} placeholder="可选备注" />
          </div>
        </div>
      </Modal>
    </div>
  );
};

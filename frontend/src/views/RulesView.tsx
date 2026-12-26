import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Empty, Input, Modal, Select, Switch, Tag, Tooltip, useApp, useThemeToken } from '../components/ui';
import type { ColumnDef } from '@tanstack/react-table';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Edit3,
  FlaskConical,
  GripVertical,
  Lock,
  Plus,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { ProxyGraph, ProxyNode, RoutingRule, RuleMatchResult, Subscription } from '../types';
import { isCatchAllRule, latencyColorClass } from '../utils/format';
import { TargetPickerModal, TargetPickerTrigger } from '../components/TargetPickerModal';
import { VirtualDataTable } from '../components/VirtualDataTable';
import { RuleModal, setLastRuleTarget } from './RuleModal';
import { useTelemetryStore } from '../stores';

const RuleHitsCell: React.FC<{
  ruleId: string;
  initialHits: number;
  onJumpConnections: () => void;
}> = ({ ruleId, initialHits, onJumpConnections }) => {
  const hits = useTelemetryStore((s) => s.ruleHits[ruleId] ?? initialHits);
  const activeCnt = useTelemetryStore((s) => s.activeConnCountByRule[ruleId] || 0);
  return (
    <div className="tabular-nums text-right">
      <div className="font-mono text-xs">{(hits || 0).toLocaleString()}</div>
      {activeCnt > 0 ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onJumpConnections();
          }}
          className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-mono text-[#389e0d] hover:underline cursor-pointer bg-transparent border-0 p-0"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#52c41a]" />
          {activeCnt} 活跃
        </button>
      ) : (
        <div className="mt-0.5 text-[11px] font-mono opacity-40">0 活跃</div>
      )}
    </div>
  );
};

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

interface RulesViewProps {
  rules: RoutingRule[];
  proxies: ProxyNode[];
  proxyGraphs: ProxyGraph[];
  subscriptions: Subscription[];
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
  highlightedRuleId?: string | null;
  onClearHighlightedRule?: () => void;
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
  proxyGraphs,
  subscriptions,
  resolveTargetLabel,
  resolveTargetColor,
  highlightedRuleId = null,
  onClearHighlightedRule,
  onSaveRule,
  onDeleteRule,
  onReorderRules,
  onToggleRule,
  onUpdateTarget,
  onTestMatch,
  onJumpConnections,
}) => {
  const { token } = useThemeToken();
  const { modal } = useApp();
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState('ALL');
  const [simOpen, setSimOpen] = useState(false);
  const [testProc, setTestProc] = useState('chrome.exe');
  const [testDomain, setTestDomain] = useState('api.example.com');
  const [simResult, setSimResult] = useState<RuleMatchResult | null>(null);

  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  useEffect(() => {
    if (!highlightedRuleId || !onClearHighlightedRule) return;
    const timer = window.setTimeout(() => {
      onClearHighlightedRule();
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [highlightedRuleId, onClearHighlightedRule]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<RoutingRule | null>(null);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const [targetPickerRuleId, setTargetPickerRuleId] = useState<string | null>(null);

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
      const isSubPolicy = (r.subMode === 'follow' || r.subMode === 'override') && Boolean(r.subscriptionId);
      const isSub = !isSubPolicy && r.target.startsWith('sub-group:');
      const isGroup = proxyGraphs.some((g) => g.id === r.target);
      const okMode =
        modeFilter === 'ALL' ||
        (modeFilter === 'DIRECT' && isDirect) ||
        (modeFilter === 'SUB_POLICY' && isSubPolicy) ||
        (modeFilter === 'SUB' && isSub) ||
        (modeFilter === 'GROUP' && isGroup) ||
        (modeFilter === 'NODE' && !isDirect && !isSub && !isSubPolicy && !isGroup);
      const okQ =
        !q ||
        getRuleName(r).toLowerCase().includes(q) ||
        r.processes.some((p) => p.toLowerCase().includes(q)) ||
        r.dests.some((d) => d.toLowerCase().includes(q)) ||
        (r.note || '').toLowerCase().includes(q) ||
        resolveTargetLabel(r.target).toLowerCase().includes(q);
      return okMode && okQ;
    });
  }, [rules, modeFilter, search, proxyGraphs, resolveTargetLabel]);

  const canDrag = search.trim() === '' && modeFilter === 'ALL';

  const protectedCatchAllId = useMemo(() => {
    for (let i = rules.length - 1; i >= 0; i--) {
      if (isCatchAllRule(rules[i])) return rules[i].id;
    }
    return null;
  }, [rules]);

  const openTableTargetPicker = (rule: RoutingRule) => {
    setTargetPickerRuleId(rule.id);
    setTargetPickerOpen(true);
  };

  const handleTargetPickerSelect = (value: string) => {
    if (targetPickerRuleId) {
      setLastRuleTarget(value);
      void onUpdateTarget(targetPickerRuleId, value);
    }
    setTargetPickerOpen(false);
  };

  const pickerCurrentValue = targetPickerRuleId
    ? rules.find((r) => r.id === targetPickerRuleId)?.target || 'DIRECT'
    : 'DIRECT';

  const moveRule = async (idx: number, dir: number) => {
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= rules.length) return;
    if (isCatchAllRule(rules[idx]) || isCatchAllRule(rules[targetIdx])) return;
    const copy = [...rules];
    const [item] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, item);
    await onReorderRules(copy.map((r) => r.id));
  };

  const handleDrop = useCallback(
    async (targetRule: RoutingRule, transferId?: string) => {
      const sourceId = dragId || transferId || null;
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
    },
    [dragId, onReorderRules, rules]
  );

  const openNew = () => {
    setEditing(null);
    setModalOpen(true);
  };

  const openEdit = (r: RoutingRule) => {
    setEditing(r);
    setModalOpen(true);
  };

  const handleSaveModal = async (rule: RoutingRule) => {
    await onSaveRule(rule);
    setModalOpen(false);
  };

  const tableColumns = useMemo<ColumnDef<RoutingRule, unknown>[]>(
    () => [
      {
        id: 'priority',
        header: '优先级',
        size: 120,
        minSize: 108,
        enableSorting: false,
        cell: ({ row }) => {
          const rule = row.original;
          const realIdx = rules.findIndex((r) => r.id === rule.id);
          const isCatchAll = isCatchAllRule(rule);
          const isNextCatchAll = realIdx >= 0 && realIdx + 1 < rules.length && isCatchAllRule(rules[realIdx + 1]);
          return (
            <div
              className="flex items-center gap-1 whitespace-nowrap"
              onClick={(e) => e.stopPropagation()}
            >
              {isCatchAll ? (
                <Tooltip title="默认兜底规则固定在最底部">
                  <span className="w-4 h-4 inline-flex items-center justify-center opacity-40">
                    <Lock className="w-3 h-3" />
                  </span>
                </Tooltip>
              ) : (
                <Tooltip title={canDrag ? '拖拽调整优先级' : '清空搜索/筛选后可拖拽'}>
                  <span
                    draggable={canDrag}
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
                </Tooltip>
              )}
              <span className="w-6 text-xs font-mono opacity-60 tabular-nums">#{realIdx + 1}</span>
              <Tooltip title={isCatchAll ? '默认兜底规则固定在底部' : '上移优先级'}>
                <button
                  type="button"
                  disabled={isCatchAll || realIdx === 0}
                  onClick={() => moveRule(realIdx, -1)}
                  className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
              <Tooltip title={isCatchAll || isNextCatchAll ? '不可移动至默认兜底之下' : '下移优先级'}>
                <button
                  type="button"
                  disabled={isCatchAll || realIdx === rules.length - 1 || isNextCatchAll}
                  onClick={() => moveRule(realIdx, 1)}
                  className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-25 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>
          );
        },
      },
      {
        id: 'name',
        header: '规则名称',
        size: 130,
        minSize: 80,
        enableSorting: false,
        cell: ({ row }) => {
          const rule = row.original;
          return (
            <Tooltip title={getRuleName(rule)}>
              <div className="text-xs font-medium truncate w-full">
                {getRuleName(rule)}
              </div>
            </Tooltip>
          );
        },
      },
      {
        id: 'processes',
        header: '进程名',
        size: 160,
        minSize: 80,
        enableSorting: false,
        cell: ({ row }) => {
          const rule = row.original;
          return rule.processes?.length > 0 ? (
            <Tooltip title={<div className="whitespace-pre-line font-mono text-xs">{rule.processes.join('\n')}</div>}>
              <div className="font-mono text-xs truncate select-text w-full">
                {rule.processes.join(', ')}
              </div>
            </Tooltip>
          ) : (
            <span className="text-xs opacity-40">不限进程</span>
          );
        },
      },
      {
        id: 'dests',
        header: '访问目标',
        size: 220,
        minSize: 120,
        enableSorting: false,
        cell: ({ row }) => {
          const rule = row.original;
          const isSimHit = simOpen && simResult?.rule?.id === rule.id;
          const isSubPolicy = (rule.subMode === 'follow' || rule.subMode === 'override') && Boolean(rule.subscriptionId);
          const sub = isSubPolicy ? subscriptions.find((s) => s.id === rule.subscriptionId) : undefined;
          return (
            <div className="min-w-0 w-full">
              <div className="flex items-center gap-1.5 min-w-0">
                {isSubPolicy ? (
                  <div className="flex items-center gap-1.5 flex-1 min-w-0">
                    <Tag color="geekblue" style={{ margin: 0, flexShrink: 0 }}>
                      订阅规则
                    </Tag>
                    <span className="text-xs truncate">
                      {sub?.name || rule.subscriptionId}
                      {sub?.rules?.length ? ` (${sub.rules.length} 条)` : ''}
                    </span>
                  </div>
                ) : (
                  <Tooltip title={<div className="whitespace-pre-line font-mono text-xs">{(rule.dests?.length ? rule.dests : ['*']).join('\n')}</div>}>
                    <div className="font-mono text-xs truncate flex-1 min-w-0 select-text">
                      {(rule.dests?.length ? rule.dests : ['*']).join(', ')}
                    </div>
                  </Tooltip>
                )}
                {isSimHit && (
                  <Tag color="processing" style={{ margin: 0, flexShrink: 0 }}>
                    模拟命中
                  </Tag>
                )}
              </div>
              {rule.note && (
                <Tooltip title={rule.note}>
                  <div
                    className="text-[11px] mt-0.5 truncate"
                    style={{ color: token.colorTextSecondary }}
                  >
                    {rule.note}
                  </div>
                </Tooltip>
              )}
            </div>
          );
        },
      },
      {
        id: 'target',
        header: '代理方式',
        size: 196,
        minSize: 132,
        enableSorting: false,
        cell: ({ row }) => {
          const rule = row.original;
          const isSubPolicy = (rule.subMode === 'follow' || rule.subMode === 'override') && Boolean(rule.subscriptionId);
          const sub = isSubPolicy ? subscriptions.find((s) => s.id === rule.subscriptionId) : undefined;
          const isOverride = isSubPolicy && rule.subMode === 'override' && Boolean(rule.overrideTarget);
          const label = isSubPolicy
            ? isOverride
              ? resolveTargetLabel(rule.overrideTarget!)
              : '遵循订阅代理组'
            : resolveTargetLabel(rule.target);
          const colorKey = isSubPolicy
            ? isOverride
              ? resolveTargetColor(rule.overrideTarget!)
              : 'geekblue'
            : resolveTargetColor(rule.target);
          const tooltipTitle = isSubPolicy
            ? isOverride
              ? `点击修改：使用 ${sub?.name || '订阅'} 规则（保留 DIRECT/REJECT），其余统一走 ${label}`
              : `点击修改：使用 ${sub?.name || '订阅'} 规则里的代理组策略`
            : '点击切换代理方式';

          return (
            <TargetPickerTrigger
              size="small"
              label={label}
              color={colorKey}
              tooltip={tooltipTitle}
              onClick={(e) => {
                e.stopPropagation();
                if (isSubPolicy) {
                  openEdit(rule);
                } else {
                  openTableTargetPicker(rule);
                }
              }}
            />
          );
        },
      },
      {
        id: 'hits',
        header: '命中 / 活跃',
        size: 100,
        minSize: 80,
        enableSorting: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const rule = row.original;
          return (
            <RuleHitsCell
              ruleId={rule.id}
              initialHits={rule.hits || 0}
              onJumpConnections={onJumpConnections}
            />
          );
        },
      },
      {
        id: 'enabled',
        header: '启用 / 操作',
        size: 132,
        minSize: 112,
        enableSorting: false,
        enableResizing: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const rule = row.original;
          const isProtectedCatchAll = rule.id === protectedCatchAllId;
          return (
            <div
              className="inline-flex items-center justify-end gap-2 whitespace-nowrap"
              onClick={(e) => e.stopPropagation()}
            >
              <Switch size="small" checked={rule.enabled} onChange={(c) => onToggleRule(rule.id, c)} />
              <div className="inline-flex items-center gap-0.5">
                <Button type="text" size="small" icon={<Edit3 className="w-3.5 h-3.5" />} onClick={() => openEdit(rule)} />
                <Button
                  type="text"
                  danger
                  size="small"
                  disabled={isProtectedCatchAll}
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  onClick={() => {
                    if (isProtectedCatchAll) return;
                    modal.confirm({
                      title: '确认删除此分流规则？',
                      content: getRuleName(rule),
                      okText: '删除',
                      okButtonProps: { danger: true },
                      cancelText: '取消',
                      onOk: () => onDeleteRule(rule.id),
                    });
                  }}
                />
              </div>
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      canDrag,
      modal,
      onDeleteRule,
      onJumpConnections,
      onToggleRule,
      protectedCatchAllId,
      resolveTargetColor,
      resolveTargetLabel,
      rules,
      simOpen,
      simResult,
      token.colorTextSecondary,
    ]
  );

  const getRuleRowProps = useCallback(
    (rule: RoutingRule): React.HTMLAttributes<HTMLDivElement> => {
      const isCatchAll = isCatchAllRule(rule);
      const isHighlighted = Boolean(highlightedRuleId && rule.id === highlightedRuleId);
      const isSimHit = simOpen && simResult?.rule?.id === rule.id;
      const isDragging = dragId === rule.id;
      const isDragOver = dragOverId === rule.id && !isCatchAll;
      return {
        onDoubleClick: (e) => {
          if ((e.target as HTMLElement).closest('button, [role="switch"]')) return;
          openEdit(rule);
        },
        onDragOver: (e) => {
          if (!dragId || isCatchAll || dragId === rule.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dragOverId !== rule.id) setDragOverId(rule.id);
        },
        onDrop: (e) => {
          e.preventDefault();
          void handleDrop(rule, e.dataTransfer?.getData('text/plain'));
        },
        style: {
          borderTop: isDragOver ? `2px solid ${token.colorPrimary}` : undefined,
          boxShadow: isHighlighted ? `inset 3px 0 0 ${token.colorPrimary}` : undefined,
          backgroundColor: isHighlighted
            ? `${token.colorPrimary}22`
            : isSimHit
            ? `${token.colorPrimary}16`
            : isCatchAll
            ? token.colorFillQuaternary
            : undefined,
          transition: 'background-color 0.6s ease, box-shadow 0.6s ease',
          opacity: isDragging ? 0.45 : rule.enabled ? 1 : 0.6,
        },
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dragId, dragOverId, handleDrop, highlightedRuleId, simOpen, simResult, token.colorFillQuaternary, token.colorPrimary]
  );

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="shrink-0 flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            分流规则引擎
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            按列表从上到下匹配：进程名（留空不限，支持 *）+ 访问目标（域名 / CIDR，支持 *）→ 代理方式
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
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

      {simOpen && (() => {
        const targetAccent = (color: string) => {
          switch (color) {
            case 'green': return token.colorSuccess;
            case 'red': return token.colorError;
            case 'cyan': return '#13c2c2';
            case 'purple': return '#9254de';
            case 'geekblue': return '#597ef7';
            default: return token.colorPrimary;
          }
        };
        const matched = Boolean(simResult?.matched && simResult.rule);
        const rule = simResult?.rule;
        const finalTarget = simResult?.finalTarget || rule?.target || '';
        const verdictLabel = simResult?.targetLabel || (finalTarget ? resolveTargetLabel(finalTarget) : '');
        const verdictAccent = matched
          ? targetAccent(resolveTargetColor(finalTarget))
          : token.colorTextTertiary;
        return (
          <div className="shrink-0 rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span
                className="inline-flex items-center gap-1.5 text-xs font-semibold shrink-0"
                style={{ color: token.colorText }}
              >
                <FlaskConical className="w-3.5 h-3.5" style={{ color: token.colorPrimary }} />
                命中测试
              </span>
              <div className="hidden sm:block w-px h-3.5 mx-0.5 shrink-0 bg-black/[0.08] dark:bg-white/[0.08]" />
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
                <label className="flex items-center gap-1.5 flex-1 basis-[200px] max-w-[340px] min-w-[170px] rounded-md px-2.5 h-8 bg-zinc-100/80 dark:bg-white/[0.04] cursor-text">
                  <span className="text-xs shrink-0" style={{ color: token.colorTextTertiary }}>
                    进程
                  </span>
                  <Input
                    variant="borderless"
                    size="small"
                    value={testProc}
                    onChange={(e) => setTestProc(e.target.value)}
                    placeholder="chrome.exe"
                    allowClear
                    className="font-mono text-xs flex-1 min-w-0"
                    style={{ padding: 0, backgroundColor: 'transparent' }}
                  />
                </label>
                <label className="flex items-center gap-1.5 flex-1 basis-[200px] max-w-[340px] min-w-[170px] rounded-md px-2.5 h-8 bg-zinc-100/80 dark:bg-white/[0.04] cursor-text">
                  <span className="text-xs shrink-0" style={{ color: token.colorTextTertiary }}>
                    域名
                  </span>
                  <Input
                    variant="borderless"
                    size="small"
                    value={testDomain}
                    onChange={(e) => setTestDomain(e.target.value)}
                    placeholder="example.com"
                    allowClear
                    className="font-mono text-xs flex-1 min-w-0"
                    style={{ padding: 0, backgroundColor: 'transparent' }}
                  />
                </label>
              </div>
              <Tooltip title="关闭命中测试">
                <Button
                  type="text"
                  size="small"
                  icon={<X className="w-3.5 h-3.5" />}
                  onClick={() => setSimOpen(false)}
                  className="ml-auto shrink-0"
                  style={{ color: token.colorTextTertiary }}
                />
              </Tooltip>
            </div>

            <div
              className="flex flex-col gap-1.5 px-3 py-2 border-t border-black/[0.05] dark:border-white/[0.06] text-xs"
              style={{
                backgroundColor: matched ? `${verdictAccent}0A` : undefined,
              }}
            >
              {matched && rule ? (
                <>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0">
                    <span className="inline-flex items-center gap-1 shrink-0">
                      <span className="font-medium" style={{ color: token.colorTextSecondary }}>
                        命中
                      </span>
                      <span
                        className="font-mono font-semibold rounded px-1.5 py-px text-[11px] tabular-nums"
                        style={{
                          color: token.colorPrimary,
                          backgroundColor: `${token.colorPrimary}14`,
                        }}
                      >
                        #{simResult.index}
                      </span>
                    </span>
                    <Tooltip
                      title={`${getRuleName(rule)} (${rule.processes.length > 0 ? rule.processes.join(', ') : '不限进程'} · ${rule.dests.join(', ')})`}
                    >
                      <span
                        className="font-semibold truncate max-w-[260px]"
                        style={{ color: token.colorText }}
                      >
                        {getRuleName(rule)}
                      </span>
                    </Tooltip>
                    {simResult.subRule && (
                      <>
                        <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-35" />
                        <code
                          className="font-mono text-[11px] rounded px-1.5 py-0.5 break-all max-w-full leading-snug select-text"
                          style={{
                            color: token.colorTextSecondary,
                            backgroundColor: token.colorFillTertiary,
                          }}
                        >
                          {simResult.subRule}
                        </code>
                      </>
                    )}
                    <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-35" />
                    <span
                      className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-semibold shrink-0"
                      style={{
                        color: verdictAccent,
                        backgroundColor: `${verdictAccent}14`,
                      }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: verdictAccent }}
                      />
                      {verdictLabel}
                    </span>
                    {simResult.overridden && (
                      <Tag color="orange" style={{ margin: 0, lineHeight: '18px' }}>
                        覆写
                      </Tag>
                    )}
                  </div>
                  {simResult.resolutionPath && (() => {
                    const hops = simResult.resolutionPath.split(' → ').filter(Boolean);
                    return (
                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        <span
                          className="shrink-0 text-[11px] mr-0.5"
                          style={{ color: token.colorTextTertiary }}
                        >
                          解析路径
                        </span>
                        {hops.map((hop, idx) => {
                          const isLast = idx === hops.length - 1;
                          return (
                            <React.Fragment key={`${idx}-${hop}`}>
                              {idx > 0 && (
                                <ChevronRight className="w-3 h-3 shrink-0 opacity-35" />
                              )}
                              <span
                                className={`font-mono text-[11px] break-all leading-snug select-text ${
                                  isLast && hops.length > 1
                                    ? 'font-semibold rounded px-1.5 py-px'
                                    : ''
                                }`}
                                style={
                                  isLast && hops.length > 1
                                    ? {
                                        color: token.colorText,
                                        backgroundColor: token.colorFillTertiary,
                                      }
                                    : { color: token.colorTextSecondary }
                                }
                              >
                                {hop}
                              </span>
                            </React.Fragment>
                          );
                        })}
                      </div>
                    );
                  })()}
                </>
              ) : simResult ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span style={{ color: token.colorTextSecondary }}>未命中任何启用规则</span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-35" />
                  <span
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-semibold shrink-0"
                    style={{
                      color: token.colorSuccess,
                      backgroundColor: `${token.colorSuccess}14`,
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: token.colorSuccess }}
                    />
                    DIRECT · 直连
                  </span>
                  <span className="text-[11px]" style={{ color: token.colorTextTertiary }}>
                    兜底直连
                  </span>
                </div>
              ) : (
                <span style={{ color: token.colorTextTertiary }}>正在匹配…</span>
              )}
            </div>
          </div>
        );
      })()}

      {/* Borderless Filter Row */}
      <div className="shrink-0 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <Input
            prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索进程、目标或备注..."
            allowClear
            style={{ width: 220 }}
          />
          <Select
            value={modeFilter}
            onChange={setModeFilter}
            style={{ width: 176 }}
            options={[
              { value: 'ALL', label: '全部代理方式' },
              { value: 'SUB_POLICY', label: '订阅策略规则' },
              { value: 'NODE', label: '单个代理节点' },
              { value: 'GROUP', label: '代理编排 (LB / Chain)' },
              { value: 'SUB', label: '订阅节点池 (LB)' },
              { value: 'DIRECT', label: '直连 / 阻断' },
            ]}
          />
        </div>
        <span className="text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
          共 {filteredRules.length} 条规则
        </span>
      </div>

      {/* Flat Table Frame */}
      <div className="flex-1 min-h-0 flex flex-col rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/40 overflow-hidden">
        <VirtualDataTable<RoutingRule>
          tableId="rules"
          data={filteredRules}
          columns={tableColumns}
          getRowKey={(rule) => rule.id}
          estimateRowHeight={(rule) => (rule.note ? 56 : 48)}
          flexColumnId="dests"
          stickyRightColumnId="enabled"
          scrollToKey={highlightedRuleId}
          getRowProps={getRuleRowProps}
          emptyContent={<Empty description="没有匹配的分流规则" />}
        />
      </div>

      <RuleModal
        open={modalOpen}
        editing={editing}
        proxies={proxies}
        proxyGraphs={proxyGraphs}
        subscriptions={subscriptions}
        resolveTargetLabel={resolveTargetLabel}
        resolveTargetColor={resolveTargetColor}
        onCancel={() => setModalOpen(false)}
        onSave={handleSaveModal}
      />

      <TargetPickerModal
        open={targetPickerOpen}
        value={pickerCurrentValue}
        proxies={proxies}
        proxyGraphs={proxyGraphs}
        subscriptions={subscriptions}
        onSelect={handleTargetPickerSelect}
        onCancel={() => setTargetPickerOpen(false)}
      />
    </div>
  );
};

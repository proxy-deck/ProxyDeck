import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { App, Button, Card, Empty, Input, Modal, Popover, Select, Switch, Tag, Tooltip, theme } from 'antd';
import type { ColumnDef } from '@tanstack/react-table';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Database,
  Edit3,
  FlaskConical,
  GripVertical,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { GeoDBStatus, ProxyGroup, ProxyNode, RoutingRule, RuleMatchResult, Subscription } from '../types';
import { api, isWailsRuntime } from '../api/client';
import { isCatchAllRule, latencyColorClass } from '../utils/format';
import { TargetPickerModal } from '../components/TargetPickerModal';
import { VirtualDataTable } from '../components/VirtualDataTable';
import { RuleModal, setLastRuleTarget } from './RuleModal';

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
  proxyGroups: ProxyGroup[];
  subscriptions: Subscription[];
  activeConnCountByRule: Record<string, number>;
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
  proxyGroups,
  subscriptions,
  activeConnCountByRule,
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
  const { token } = theme.useToken();
  const { modal } = App.useApp();
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState('ALL');
  const [simOpen, setSimOpen] = useState(false);
  const [testProc, setTestProc] = useState('chrome.exe');
  const [testDomain, setTestDomain] = useState('api.example.com');
  const [simResult, setSimResult] = useState<RuleMatchResult | null>(null);
  const [geoStatus, setGeoStatus] = useState<GeoDBStatus | null>(null);
  const [updatingGeo, setUpdatingGeo] = useState(false);
  const { message } = App.useApp();

  useEffect(() => {
    if (!isWailsRuntime()) return;
    api.rule.getGeoDBStatus().then(setGeoStatus).catch(() => {});
  }, []);

  const handleUpdateGeoDB = async () => {
    if (!isWailsRuntime()) return;
    setUpdatingGeo(true);
    try {
      const next = await api.rule.updateGeoDB();
      setGeoStatus(next);
      message.success('GeoDB 数据文件已更新');
    } catch (err) {
      message.error(`更新 GeoDB 失败：${String(err)}`);
    } finally {
      setUpdatingGeo(false);
    }
  };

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
      const isGroup = proxyGroups.some((g) => g.id === r.target);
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
  }, [rules, modeFilter, search, proxyGroups, resolveTargetLabel]);

  const canDrag = search.trim() === '' && modeFilter === 'ALL';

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
                  title={canDrag ? '拖拽调整优先级' : '清空搜索/筛选后可拖拽'}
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
            <div className="text-xs font-medium truncate w-full" title={getRuleName(rule)}>
              {getRuleName(rule)}
            </div>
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
            <div className="font-mono text-xs truncate select-text w-full" title={rule.processes.join('\n')}>
              {rule.processes.join(', ')}
            </div>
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
                  <div
                    className="font-mono text-xs truncate flex-1 min-w-0 select-text"
                    title={(rule.dests?.length ? rule.dests : ['*']).join('\n')}
                  >
                    {(rule.dests?.length ? rule.dests : ['*']).join(', ')}
                  </div>
                )}
                {isSimHit && (
                  <Tag color="processing" style={{ margin: 0, flexShrink: 0 }}>
                    模拟命中
                  </Tag>
                )}
              </div>
              {rule.note && (
                <div
                  className="text-[11px] mt-0.5 truncate"
                  style={{ color: token.colorTextSecondary }}
                  title={rule.note}
                >
                  {rule.note}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: 'target',
        header: '代理方式',
        size: 190,
        minSize: 120,
        enableSorting: false,
        cell: ({ row }) => {
          const rule = row.original;
          const isSubPolicy = (rule.subMode === 'follow' || rule.subMode === 'override') && Boolean(rule.subscriptionId);
          if (isSubPolicy) {
            const sub = subscriptions.find((s) => s.id === rule.subscriptionId);
            const subName = sub?.name || '订阅';
            const isOverride = rule.subMode === 'override' && Boolean(rule.overrideTarget);
            const badgeText = isOverride
              ? resolveTargetLabel(rule.overrideTarget!)
              : '遵循订阅代理组';
            const badgeColor = isOverride ? resolveTargetColor(rule.overrideTarget!) : 'geekblue';
            return (
              <button
                type="button"
                onClick={() => openEdit(rule)}
                title={
                  isOverride
                    ? `使用 ${subName} 规则（保留 DIRECT/REJECT），其余命中统一走 ${badgeText}`
                    : `使用 ${subName} 规则里的代理组策略`
                }
                className="max-w-full inline-flex items-center gap-1 cursor-pointer bg-transparent border-0 p-0 hover:opacity-80 transition-opacity"
              >
                <Tag
                  color={badgeColor}
                  style={{
                    margin: 0,
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                  }}
                >
                  {badgeText}
                </Tag>
                <Edit3 className="w-3 h-3 opacity-35 shrink-0" />
              </button>
            );
          }
          return (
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
          const activeCnt = activeConnCountByRule[rule.id] || 0;
          return (
            <div className="tabular-nums text-right">
              <div className="font-mono text-xs">{(rule.hits || 0).toLocaleString()}</div>
              {activeCnt > 0 ? (
                <button
                  type="button"
                  onClick={onJumpConnections}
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
          const isCatchAll = isCatchAllRule(rule);
          return (
            <div className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
              <Switch size="small" checked={rule.enabled} onChange={(c) => onToggleRule(rule.id, c)} />
              <div className="inline-flex items-center gap-0.5">
                <Button type="text" size="small" icon={<Edit3 className="w-3.5 h-3.5" />} onClick={() => openEdit(rule)} />
                <Button
                  type="text"
                  danger
                  size="small"
                  disabled={isCatchAll}
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  onClick={() => {
                    if (isCatchAll) return;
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
      activeConnCountByRule,
      canDrag,
      modal,
      onDeleteRule,
      onJumpConnections,
      onToggleRule,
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
        onDragOver: (e) => {
          if (!dragId || isCatchAll || dragId === rule.id) return;
          e.preventDefault();
          if (dragOverId !== rule.id) setDragOverId(rule.id);
        },
        onDrop: () => {
          void handleDrop(rule);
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
    [dragId, dragOverId, highlightedRuleId, simOpen, simResult, token.colorFillQuaternary, token.colorPrimary]
  );

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="shrink-0">
        <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
          分流规则引擎
        </h1>
        <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
          按列表从上到下匹配：进程名（留空不限，支持 *）+ 访问目标（域名 / CIDR，支持 *）→ 代理方式
        </p>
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
        const inputBoxStyle: React.CSSProperties = {
          borderColor: token.colorBorderSecondary,
          backgroundColor: token.colorFillQuaternary,
        };
        return (
          <div
            className="shrink-0 rounded-[10px] border overflow-hidden"
            style={{
              backgroundColor: token.colorBgElevated,
              borderColor: token.colorBorderSecondary,
              boxShadow: token.boxShadowTertiary,
            }}
          >
            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span
                className="inline-flex items-center gap-1.5 text-xs font-semibold shrink-0"
                style={{ color: token.colorText }}
              >
                <FlaskConical className="w-3.5 h-3.5" style={{ color: token.colorPrimary }} />
                命中测试
              </span>
              <div
                className="hidden sm:block w-px h-3.5 mx-0.5 shrink-0"
                style={{ backgroundColor: token.colorBorderSecondary }}
              />
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
                <label
                  className="flex items-center gap-1.5 flex-1 basis-[200px] max-w-[340px] min-w-[170px] rounded-md px-2 h-8 border cursor-text"
                  style={inputBoxStyle}
                >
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
                <label
                  className="flex items-center gap-1.5 flex-1 basis-[200px] max-w-[340px] min-w-[170px] rounded-md px-2 h-8 border cursor-text"
                  style={inputBoxStyle}
                >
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
              <Button
                type="text"
                size="small"
                icon={<X className="w-3.5 h-3.5" />}
                onClick={() => setSimOpen(false)}
                title="关闭命中测试"
                className="ml-auto shrink-0"
                style={{ color: token.colorTextTertiary }}
              />
            </div>

            <div
              className="flex flex-col gap-1.5 px-3 py-2 border-t text-xs"
              style={{
                borderColor: token.colorBorderSecondary,
                backgroundColor: matched ? `${verdictAccent}0A` : token.colorFillQuaternary,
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
                    <span
                      className="font-semibold truncate max-w-[260px]"
                      style={{ color: token.colorText }}
                      title={`${getRuleName(rule)} (${rule.processes.length > 0 ? rule.processes.join(', ') : '不限进程'} · ${rule.dests.join(', ')})`}
                    >
                      {getRuleName(rule)}
                    </span>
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
                      className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-semibold shrink-0"
                      style={{
                        color: verdictAccent,
                        borderColor: `${verdictAccent}55`,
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
                  {simResult.resolutionPath && (
                    <div className="flex items-baseline gap-1.5 min-w-0">
                      <span
                        className="shrink-0 text-[11px]"
                        style={{ color: token.colorTextTertiary }}
                      >
                        解析路径
                      </span>
                      <span
                        className="font-mono text-[11px] break-all leading-relaxed select-text"
                        style={{ color: token.colorTextSecondary }}
                      >
                        {simResult.resolutionPath}
                      </span>
                    </div>
                  )}
                </>
              ) : simResult ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span style={{ color: token.colorTextSecondary }}>未命中任何启用规则</span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-35" />
                  <span
                    className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-semibold shrink-0"
                    style={{
                      color: token.colorSuccess,
                      borderColor: `${token.colorSuccess}55`,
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
                { value: 'SUB_POLICY', label: '订阅策略规则' },
                { value: 'NODE', label: '单个代理节点' },
                { value: 'GROUP', label: '代理组 (LB / Chain)' },
                { value: 'SUB', label: '订阅节点池 (LB)' },
                { value: 'DIRECT', label: '直连 / 阻断' },
              ]}
            />
            <Popover
              trigger="click"
              placement="bottomRight"
              title="GeoIP / GeoSite / ASN 数据库"
              content={
                <div className="w-[300px] space-y-2.5 text-xs">
                  <div className="opacity-65 break-all font-mono">
                    {geoStatus?.dir || '未初始化'}
                  </div>
                  <div className="space-y-1.5">
                    {(geoStatus?.files || []).map((f) => (
                      <div key={f.name} className="flex items-center justify-between gap-2">
                        <span className="font-mono">{f.name}</span>
                        {f.exists ? (
                          <Tag color="green" style={{ margin: 0 }}>
                            {(f.sizeBytes / 1024 / 1024).toFixed(1)} MB
                          </Tag>
                        ) : (
                          <Tag color="orange" style={{ margin: 0 }}>
                            未下载
                          </Tag>
                        )}
                      </div>
                    ))}
                  </div>
                  <Button
                    type="primary"
                    size="small"
                    block
                    icon={<RefreshCw className="w-3 h-3" />}
                    loading={updatingGeo}
                    onClick={handleUpdateGeoDB}
                  >
                    下载 / 更新 GeoDB
                  </Button>
                </div>
              }
            >
              <Button
                type="text"
                icon={<Database className="w-3.5 h-3.5" />}
                style={geoStatus && !geoStatus.ready ? { color: token.colorWarning } : undefined}
              >
                GeoDB
              </Button>
            </Popover>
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
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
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
      </Card>

      <RuleModal
        open={modalOpen}
        editing={editing}
        proxies={proxies}
        proxyGroups={proxyGroups}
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
        proxyGroups={proxyGroups}
        subscriptions={subscriptions}
        onSelect={handleTargetPickerSelect}
        onCancel={() => setTargetPickerOpen(false)}
      />
    </div>
  );
};

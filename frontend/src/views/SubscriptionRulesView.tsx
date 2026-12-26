import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Empty,
  Input,
  Modal,
  Segmented,
  Select,
  Switch,
  Tag,
  Tooltip,
  useApp,
  useThemeToken,
} from '../components/ui';
import type { ColumnDef } from '@tanstack/react-table';
import {
  Edit3,
  FileDiff,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  Subscription,
  SubscriptionRuleAddition,
  SubscriptionRuleOverride,
  SubscriptionRulePatch,
  SubscriptionRulePatchInfo,
} from '../types';
import { CopyButton } from '../components/CopyButton';
import { TargetPickerTrigger } from '../components/TargetPickerModal';
import { VirtualDataTable } from '../components/VirtualDataTable';
import {
  COMMON_CLASH_RULE_TYPES,
  buildSubscriptionRuleRows,
  clashRuleMatchKey,
  formatClashRule,
  parseClashRule,
  type SubRuleDisplayRow,
} from '../utils/clashRules';

interface SubscriptionRulesViewProps {
  subscriptions: Subscription[];
  onLoadPatchInfo: (subId: string) => Promise<SubscriptionRulePatchInfo>;
  onSavePatch: (subId: string, patch: SubscriptionRulePatch) => Promise<SubscriptionRulePatchInfo>;
  onResetPatch: (subId: string) => Promise<SubscriptionRulePatchInfo>;
}

const RULE_TYPE_COLOR: Record<string, string> = {
  DOMAIN: 'blue',
  'DOMAIN-SUFFIX': 'blue',
  'DOMAIN-KEYWORD': 'cyan',
  'DOMAIN-REGEX': 'cyan',
  GEOSITE: 'geekblue',
  GEOIP: 'purple',
  'IP-CIDR': 'purple',
  'IP-CIDR6': 'purple',
  'IP-ASN': 'purple',
  'RULE-SET': 'gold',
  'PROCESS-NAME': 'green',
  MATCH: 'orange',
};

const targetSemanticColor = (target: string): string => {
  const upper = (target || '').trim().toUpperCase();
  if (upper === 'DIRECT') return 'green';
  if (upper === 'REJECT' || upper === 'REJECT-DROP') return 'red';
  return 'geekblue';
};

const CUSTOM_TARGET_SENTINEL = '__custom_target__';

export const SubscriptionRulesView: React.FC<SubscriptionRulesViewProps> = ({
  subscriptions,
  onLoadPatchInfo,
  onSavePatch,
  onResetPatch,
}) => {
  const { token } = useThemeToken();
  const { modal, message } = useApp();

  const [selectedSubId, setSelectedSubId] = useState<string>(() => {
    const withRules = subscriptions.find((s) => (s.rules?.length || 0) > 0);
    return withRules?.id || subscriptions[0]?.id || '';
  });

  useEffect(() => {
    if (subscriptions.length === 0) {
      setSelectedSubId('');
      return;
    }
    if (!subscriptions.some((s) => s.id === selectedSubId)) {
      const withRules = subscriptions.find((s) => (s.rules?.length || 0) > 0);
      setSelectedSubId(withRules?.id || subscriptions[0].id);
    }
  }, [subscriptions, selectedSubId]);

  const currentSub = useMemo(
    () => subscriptions.find((s) => s.id === selectedSubId) || null,
    [subscriptions, selectedSubId]
  );

  const [patchInfoBySub, setPatchInfoBySub] = useState<Record<string, SubscriptionRulePatchInfo>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!selectedSubId) return;
    let cancelled = false;
    onLoadPatchInfo(selectedSubId)
      .then((info) => {
        if (!cancelled) {
          setPatchInfoBySub((prev) => ({ ...prev, [selectedSubId]: info }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedSubId, onLoadPatchInfo]);

  const activePatch: SubscriptionRulePatch = useMemo(() => {
    const fromSub = currentSub?.rulePatch;
    const fromInfo = selectedSubId ? patchInfoBySub[selectedSubId]?.patch : undefined;
    const src = fromSub || fromInfo;
    return {
      version: src?.version ?? 1,
      subscriptionId: selectedSubId,
      updatedAt: src?.updatedAt,
      overrides: Array.isArray(src?.overrides) ? src!.overrides! : [],
      additions: Array.isArray(src?.additions) ? src!.additions! : [],
    };
  }, [currentSub?.rulePatch, patchInfoBySub, selectedSubId]);

  const patchFilePath = selectedSubId ? patchInfoBySub[selectedSubId]?.filePath || '' : '';

  const { rows, stats } = useMemo(
    () => buildSubscriptionRuleRows(currentSub?.rules, activePatch),
    [currentSub?.rules, activePatch]
  );

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [targetFilter, setTargetFilter] = useState('ALL');
  const [diffViewerOpen, setDiffViewerOpen] = useState(false);

  // Edit / Add rule modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<SubRuleDisplayRow | null>(null);
  const [ruleType, setRuleType] = useState('DOMAIN-SUFFIX');
  const [rulePayload, setRulePayload] = useState('');
  const [ruleTarget, setRuleTarget] = useState('DIRECT');
  const [customTargetMode, setCustomTargetMode] = useState(false);
  const [ruleParams, setRuleParams] = useState('');
  const [rawRule, setRawRule] = useState('');
  const [addPosition, setAddPosition] = useState<'top' | 'before-match' | 'bottom'>('top');

  // Known targets from this subscription (DIRECT, REJECT, proxyGroups, plus targets appearing in rules).
  const knownTargets = useMemo(() => {
    const set = new Set<string>(['DIRECT', 'REJECT']);
    (currentSub?.proxyGroups || []).forEach((g) => {
      if (g.name) set.add(g.name);
    });
    rows.forEach((r) => {
      if (r.parsed.target) set.add(r.parsed.target);
    });
    return Array.from(set);
  }, [currentSub?.proxyGroups, rows]);

  const ruleTypeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    rows.forEach((r) => {
      const tp = r.parsed.type || 'OTHER';
      counts.set(tp, (counts.get(tp) || 0) + 1);
    });
    return [
      { value: 'ALL', label: '全部类型' },
      ...Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([tp, cnt]) => ({ value: tp, label: `${tp} (${cnt})` })),
    ];
  }, [rows]);

  const targetFilterOptions = useMemo(() => {
    const counts = new Map<string, number>();
    rows.forEach((r) => {
      const tgt = r.parsed.target || '未知';
      counts.set(tgt, (counts.get(tgt) || 0) + 1);
    });
    return [
      { value: 'ALL', label: '全部策略目标' },
      ...Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([tgt, cnt]) => ({ value: tgt, label: `${tgt} (${cnt})` })),
    ];
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      const okStatus =
        statusFilter === 'ALL' ||
        (statusFilter === 'DIFF' && r.status !== 'upstream') ||
        (statusFilter === 'MODIFIED' && (r.status === 'modified' || r.status === 'orphaned')) ||
        (statusFilter === 'ADDED' && r.status === 'added') ||
        (statusFilter === 'DISABLED' && r.status === 'disabled') ||
        (statusFilter === 'UPSTREAM' && r.status === 'upstream');
      const okType = typeFilter === 'ALL' || (r.parsed.type || 'OTHER') === typeFilter;
      const okTarget = targetFilter === 'ALL' || (r.parsed.target || '未知') === targetFilter;
      const okQ =
        !q ||
        r.rule.toLowerCase().includes(q) ||
        (r.origRule || '').toLowerCase().includes(q);
      return okStatus && okType && okTarget && okQ;
    });
  }, [rows, search, statusFilter, typeFilter, targetFilter]);

  const commitPatch = useCallback(
    async (nextPatch: SubscriptionRulePatch, successMsg?: string) => {
      if (!selectedSubId) return;
      setSaving(true);
      try {
        const info = await onSavePatch(selectedSubId, nextPatch);
        setPatchInfoBySub((prev) => ({ ...prev, [selectedSubId]: info }));
        if (successMsg) message.success(successMsg);
      } finally {
        setSaving(false);
      }
    },
    [selectedSubId, onSavePatch, message]
  );

  const upsertOverride = useCallback(
    (patch: SubscriptionRulePatch, nextOv: SubscriptionRuleOverride | null, matchOrig: string): SubscriptionRulePatch => {
      const list = [...(patch.overrides || [])];
      const idx = list.findIndex((o) => o.origRule === matchOrig);
      if (nextOv === null) {
        if (idx >= 0) list.splice(idx, 1);
      } else if (idx >= 0) {
        list[idx] = nextOv;
      } else {
        list.push(nextOv);
      }
      return { ...patch, overrides: list };
    },
    []
  );

  const handleToggleRow = useCallback(
    async (row: SubRuleDisplayRow, nextEnabled: boolean) => {
      if (row.status === 'added' && row.additionId) {
        const nextAdds = (activePatch.additions || []).map((a) =>
          a.id === row.additionId ? { ...a, enabled: nextEnabled } : a
        );
        await commitPatch({ ...activePatch, additions: nextAdds });
        return;
      }
      const keyOrig = row.overrideOrigRule || row.origRule || row.rule;
      const existing = (activePatch.overrides || []).find((o) => o.origRule === keyOrig);
      if (nextEnabled) {
        // Re-enabling: if it had no edited rule (or matches upstream), drop override; else keep edited rule.
        if (!existing || !existing.rule || existing.rule === row.origRule) {
          const next = upsertOverride(activePatch, null, keyOrig);
          await commitPatch(next);
        } else {
          const next = upsertOverride(
            activePatch,
            { ...existing, disabled: false },
            keyOrig
          );
          await commitPatch(next);
        }
      } else {
        const next = upsertOverride(
          activePatch,
          {
            origRule: keyOrig,
            matchKey: existing?.matchKey || row.matchKey,
            rule: existing?.rule || (row.status === 'modified' ? row.rule : ''),
            disabled: true,
          },
          keyOrig
        );
        await commitPatch(next);
      }
    },
    [activePatch, commitPatch, upsertOverride]
  );

  const handleRevertRow = useCallback(
    async (row: SubRuleDisplayRow) => {
      const keyOrig = row.overrideOrigRule || row.origRule || row.rule;
      const next = upsertOverride(activePatch, null, keyOrig);
      await commitPatch(next, '已还原为订阅原始规则');
    },
    [activePatch, commitPatch, upsertOverride]
  );

  const handleDeleteAddedOrOrphaned = useCallback(
    async (row: SubRuleDisplayRow) => {
      if (row.status === 'added' && row.additionId) {
        const nextAdds = (activePatch.additions || []).filter((a) => a.id !== row.additionId);
        await commitPatch({ ...activePatch, additions: nextAdds }, '已删除新增规则');
        return;
      }
      if (row.status === 'orphaned') {
        const keyOrig = row.overrideOrigRule || row.origRule || row.rule;
        const next = upsertOverride(activePatch, null, keyOrig);
        await commitPatch(next, '已移除保留的差异规则');
      }
    },
    [activePatch, commitPatch, upsertOverride]
  );

  const openAddModal = () => {
    const defaultTarget = currentSub?.proxyGroups?.[0]?.name || 'DIRECT';
    setEditingRow(null);
    setRuleType('DOMAIN-SUFFIX');
    setRulePayload('');
    setRuleTarget(defaultTarget);
    setCustomTargetMode(!knownTargets.includes(defaultTarget));
    setRuleParams('');
    setAddPosition('top');
    setRawRule(formatClashRule('DOMAIN-SUFFIX', '', defaultTarget));
    setEditorOpen(true);
  };

  const openEditModal = (row: SubRuleDisplayRow) => {
    const p = row.parsed;
    const tp = p.valid && p.type ? p.type : 'DOMAIN-SUFFIX';
    const tgt = p.target || 'DIRECT';
    setEditingRow(row);
    setRuleType(tp);
    setRulePayload(p.payload);
    setRuleTarget(tgt);
    setCustomTargetMode(!knownTargets.includes(tgt));
    setRuleParams(p.params.join(', '));
    setAddPosition((row.additionPosition as 'top' | 'before-match' | 'bottom') || 'top');
    setRawRule(row.rule);
    setEditorOpen(true);
  };

  const syncRawFromFields = (tp: string, payload: string, target: string, paramsStr: string) => {
    const params = paramsStr
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setRawRule(formatClashRule(tp, payload, target, params));
  };

  const handleRawRuleChange = (val: string) => {
    setRawRule(val);
    const p = parseClashRule(val);
    if (p.valid) {
      setRuleType(p.type);
      setRulePayload(p.payload);
      setRuleTarget(p.target);
      setCustomTargetMode(!knownTargets.includes(p.target));
      setRuleParams(p.params.join(', '));
    }
  };

  const handleSaveEditor = async () => {
    const cleaned = rawRule.trim();
    const parsed = parseClashRule(cleaned);
    if (!parsed.valid) {
      message.warning('规则格式无效，示例：DOMAIN-SUFFIX,openai.com,DIRECT');
      return;
    }
    if (!editingRow) {
      const nextAdd: SubscriptionRuleAddition = {
        id: `add-${Date.now()}`,
        rule: cleaned,
        position: addPosition,
        enabled: true,
      };
      await commitPatch(
        { ...activePatch, additions: [...(activePatch.additions || []), nextAdd] },
        '已新增订阅规则并写入差异文件'
      );
      setEditorOpen(false);
      return;
    }
    if (editingRow.status === 'added' && editingRow.additionId) {
      const nextAdds = (activePatch.additions || []).map((a) =>
        a.id === editingRow.additionId ? { ...a, rule: cleaned, position: addPosition } : a
      );
      await commitPatch({ ...activePatch, additions: nextAdds }, '已更新新增规则');
      setEditorOpen(false);
      return;
    }
    // Upstream / modified / disabled / orphaned rule
    const keyOrig = editingRow.overrideOrigRule || editingRow.origRule || editingRow.rule;
    const isSameAsOrig = editingRow.origRule && cleaned === editingRow.origRule && editingRow.enabled;
    if (isSameAsOrig) {
      const next = upsertOverride(activePatch, null, keyOrig);
      await commitPatch(next, '与订阅原始规则一致，已清理该差异项');
    } else {
      const next = upsertOverride(
        activePatch,
        {
          origRule: keyOrig,
          matchKey: editingRow.matchKey || clashRuleMatchKey(keyOrig),
          rule: cleaned,
          disabled: !editingRow.enabled,
        },
        keyOrig
      );
      await commitPatch(next, '已保存规则修改至差异文件');
    }
    setEditorOpen(false);
  };

  const handleResetAll = () => {
    if (!currentSub) return;
    modal.confirm({
      title: `重置「${currentSub.name}」的全部差异修改？`,
      content: '将删除该订阅对应的差异修改文件，并恢复为订阅下载的原始规则。',
      okText: '确认重置',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setSaving(true);
        try {
          const info = await onResetPatch(currentSub.id);
          setPatchInfoBySub((prev) => ({ ...prev, [currentSub.id]: info }));
          message.success('已重置为订阅原始规则');
        } finally {
          setSaving(false);
        }
      },
    });
  };

  const subSelectorOptions = useMemo(
    () =>
      subscriptions.map((s) => {
        const sStats = buildSubscriptionRuleRows(s.rules, s.rulePatch).stats;
        const diffPart = sStats.totalDiffs > 0 ? ` · ${sStats.totalDiffs} 项差异` : '';
        return {
          value: s.id,
          label: `${s.name} (${sStats.effectiveCount} 条${diffPart})`,
        };
      }),
    [subscriptions]
  );

  const tableColumns = useMemo<ColumnDef<SubRuleDisplayRow, unknown>[]>(
    () => [
      {
        id: 'index',
        header: '优先级',
        size: 72,
        minSize: 64,
        enableSorting: false,
        cell: ({ row }) => {
          const item = row.original;
          return (
            <span className="text-xs font-mono opacity-60 tabular-nums">
              {item.effectiveIndex !== null ? `#${item.effectiveIndex}` : '—'}
            </span>
          );
        },
      },
      {
        id: 'type',
        header: '规则类型',
        size: 146,
        minSize: 112,
        enableSorting: false,
        cell: ({ row }) => {
          const tp = row.original.parsed.type || 'RAW';
          return (
            <Tag color={RULE_TYPE_COLOR[tp] || 'default'} style={{ margin: 0, fontFamily: 'monospace', fontSize: 11 }}>
              {tp}
            </Tag>
          );
        },
      },
      {
        id: 'payload',
        header: '匹配条件',
        size: 320,
        minSize: 180,
        enableSorting: false,
        cell: ({ row }) => {
          const item = row.original;
          const mainText =
            item.parsed.type === 'MATCH'
              ? '*（兜底匹配所有剩余流量）'
              : item.parsed.payload || item.rule;
          return (
            <div className="min-w-0 w-full">
              <div className="flex items-center gap-1.5 min-w-0">
                <Tooltip title={item.rule}>
                  <span
                    className={`font-mono text-xs truncate select-text ${
                      !item.enabled ? 'line-through opacity-55' : ''
                    }`}
                  >
                    {mainText}
                  </span>
                </Tooltip>
                {item.parsed.params.map((p) => (
                  <Tag key={p} style={{ margin: 0, fontSize: 10, lineHeight: '16px', flexShrink: 0 }}>
                    {p}
                  </Tag>
                ))}
              </div>
              {item.status === 'modified' && item.origRule && (
                <Tooltip title={`订阅原始规则：${item.origRule}`}>
                  <div
                    className="text-[11px] font-mono mt-0.5 truncate line-through opacity-55"
                    style={{ color: token.colorTextSecondary }}
                  >
                    原: {item.origRule}
                  </div>
                </Tooltip>
              )}
              {item.status === 'orphaned' && (
                <div className="text-[11px] mt-0.5 truncate" style={{ color: token.colorWarning }}>
                  上游订阅已移除原规则，已保留本地修改
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: 'target',
        header: '策略目标',
        size: 196,
        minSize: 132,
        enableSorting: false,
        cell: ({ row }) => {
          const item = row.original;
          const tgt = item.parsed.target || '—';
          return (
            <TargetPickerTrigger
              size="small"
              label={tgt}
              color={targetSemanticColor(tgt)}
              tooltip="点击编辑此订阅规则"
              onClick={(e) => {
                e.stopPropagation();
                openEditModal(item);
              }}
            />
          );
        },
      },
      {
        id: 'status',
        header: '来源',
        size: 92,
        minSize: 80,
        enableSorting: false,
        cell: ({ row }) => {
          const st = row.original.status;
          switch (st) {
            case 'modified':
              return (
                <Tag color="orange" style={{ margin: 0 }}>
                  已修改
                </Tag>
              );
            case 'added':
              return (
                <Tag color="blue" style={{ margin: 0 }}>
                  手动新增
                </Tag>
              );
            case 'disabled':
              return (
                <Tag color="default" style={{ margin: 0 }}>
                  已禁用
                </Tag>
              );
            case 'orphaned':
              return (
                <Tag color="purple" style={{ margin: 0 }}>
                  已保留
                </Tag>
              );
            default:
              return (
                <span className="text-xs opacity-50">订阅原始</span>
              );
          }
        },
      },
      {
        id: 'actions',
        header: '启用 / 操作',
        size: 146,
        minSize: 132,
        enableSorting: false,
        enableResizing: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const item = row.original;
          const canRevert = item.status === 'modified' || item.status === 'disabled';
          const canDelete = item.status === 'added' || item.status === 'orphaned';
          return (
            <div
              className="inline-flex items-center justify-end gap-2 whitespace-nowrap"
              onClick={(e) => e.stopPropagation()}
            >
              <Switch
                size="small"
                checked={item.enabled}
                disabled={saving || item.status === 'orphaned'}
                onChange={(checked) => void handleToggleRow(item, checked)}
              />
              <div className="inline-flex items-center gap-0.5">
                <Tooltip title="编辑规则">
                  <Button
                    type="text"
                    size="small"
                    icon={<Edit3 className="w-3.5 h-3.5" />}
                    onClick={() => openEditModal(item)}
                  />
                </Tooltip>
                {canRevert ? (
                  <Tooltip title="还原为订阅原始规则">
                    <Button
                      type="text"
                      size="small"
                      icon={<RotateCcw className="w-3.5 h-3.5" />}
                      onClick={() => void handleRevertRow(item)}
                    />
                  </Tooltip>
                ) : canDelete ? (
                  <Tooltip title="删除此规则">
                    <Button
                      type="text"
                      danger
                      size="small"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                      onClick={() => void handleDeleteAddedOrOrphaned(item)}
                    />
                  </Tooltip>
                ) : (
                  <span className="w-7 inline-block" />
                )}
              </div>
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handleDeleteAddedOrOrphaned, handleRevertRow, handleToggleRow, saving, token.colorTextSecondary, token.colorWarning]
  );

  const getRowProps = useCallback(
    (item: SubRuleDisplayRow): React.HTMLAttributes<HTMLDivElement> => ({
      onDoubleClick: (e) => {
        if ((e.target as HTMLElement).closest('button, [role="switch"]')) return;
        openEditModal(item);
      },
      style: {
        opacity: item.enabled ? 1 : 0.55,
        backgroundColor:
          item.status === 'modified' || item.status === 'orphaned'
            ? `${token.colorWarning}0D`
            : item.status === 'added'
            ? `${token.colorPrimary}0B`
            : undefined,
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [token.colorPrimary, token.colorWarning]
  );

  const targetSelectOptions = useMemo(
    () => [
      ...knownTargets.map((t) => ({ value: t, label: t })),
      { value: CUSTOM_TARGET_SENTINEL, label: '自定义目标名称...' },
    ],
    [knownTargets]
  );

  const ruleTypeSelectOptions = useMemo(() => {
    const list = new Set(COMMON_CLASH_RULE_TYPES);
    if (ruleType) list.add(ruleType);
    return Array.from(list).map((t) => ({ value: t, label: t }));
  }, [ruleType]);

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            订阅规则管理
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            查看并编辑订阅下载的 Clash 分流规则；所有修改均单独保存为差异文件，下次更新订阅时自动保留不覆盖
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {subscriptions.length > 0 && (
            <Select
              value={selectedSubId}
              onChange={(val) => {
                setSelectedSubId(val);
                setTypeFilter('ALL');
                setTargetFilter('ALL');
              }}
              style={{ width: 250 }}
              options={subSelectorOptions}
            />
          )}
          {currentSub && stats.totalDiffs > 0 && (
            <Button
              type="text"
              danger
              icon={<RotateCcw className="w-3.5 h-3.5" />}
              disabled={saving}
              onClick={handleResetAll}
            >
              重置修改
            </Button>
          )}
          <Button
            type="primary"
            icon={<Plus className="w-3.5 h-3.5" />}
            disabled={!currentSub || saving}
            onClick={openAddModal}
          >
            新增规则
          </Button>
        </div>
      </div>

      {/* Diff status bar */}
      {currentSub && (stats.totalDiffs > 0 || patchFilePath) && (
        <div
          className="shrink-0 rounded-[10px] border px-3 py-2 flex items-center justify-between gap-3 flex-wrap text-xs"
          style={{
            borderColor: stats.totalDiffs > 0 ? `${token.colorWarning}45` : token.colorBorderSecondary,
            backgroundColor: stats.totalDiffs > 0 ? `${token.colorWarning}0C` : token.colorFillQuaternary,
          }}
        >
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <FileDiff
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: stats.totalDiffs > 0 ? token.colorWarning : token.colorTextTertiary }}
            />
            {stats.totalDiffs > 0 ? (
              <span style={{ color: token.colorText }}>
                当前存在 <strong>{stats.totalDiffs}</strong> 项差异修改
                <span className="mx-1.5 opacity-40">·</span>
                <span style={{ color: token.colorTextSecondary }}>
                  修改 {stats.modified} · 禁用 {stats.disabled} · 新增 {stats.added}
                  {stats.orphaned > 0 ? ` · 上游移除已保留 ${stats.orphaned}` : ''}
                </span>
              </span>
            ) : (
              <span style={{ color: token.colorTextSecondary }}>
                当前与订阅原始规则完全一致（编辑任意规则后将自动生成差异文件）
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 min-w-0 max-w-full">
            {patchFilePath && (
              <div className="inline-flex items-center gap-1 min-w-0 max-w-[360px]">
                <Tooltip title={`差异文件路径：${patchFilePath}`}>
                  <span
                    className="font-mono text-[11px] truncate"
                    style={{ color: token.colorTextSecondary }}
                  >
                    {patchFilePath}
                  </span>
                </Tooltip>
                <CopyButton text={patchFilePath} label="复制差异文件路径" />
              </div>
            )}
            {stats.totalDiffs > 0 && (
              <Button
                type="text"
                size="small"
                onClick={() => setDiffViewerOpen(true)}
                style={{ color: token.colorPrimary }}
              >
                查看差异文件
              </Button>
            )}
          </div>
        </div>
      )}

      {subscriptions.length === 0 ? (
        <div className="flex-1 min-h-0 flex items-center justify-center rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/40">
          <Empty description="暂无订阅源，请先在「代理池 → Clash 订阅源」导入订阅" />
        </div>
      ) : (
        <>
          {/* Filter Row */}
          <div className="shrink-0 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索域名、关键词、IP、策略目标..."
                allowClear
                style={{ width: 230 }}
              />
              <Select
                value={statusFilter}
                onChange={setStatusFilter}
                style={{ width: 138 }}
                options={[
                  { value: 'ALL', label: '全部状态' },
                  { value: 'DIFF', label: `仅看差异 (${stats.totalDiffs})` },
                  { value: 'MODIFIED', label: `已修改 (${stats.modified + stats.orphaned})` },
                  { value: 'ADDED', label: `手动新增 (${stats.added})` },
                  { value: 'DISABLED', label: `已禁用 (${stats.disabled})` },
                  { value: 'UPSTREAM', label: '订阅原始' },
                ]}
              />
              <Select
                value={typeFilter}
                onChange={setTypeFilter}
                style={{ width: 168 }}
                options={ruleTypeOptions}
              />
              <Select
                value={targetFilter}
                onChange={setTargetFilter}
                style={{ width: 168 }}
                options={targetFilterOptions}
              />
            </div>
            <span className="text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
              显示 {filteredRows.length} / 共 {rows.length} 条（生效 {stats.effectiveCount} 条）
            </span>
          </div>

          {/* Virtual Table */}
          <div className="flex-1 min-h-0 flex flex-col rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/40 overflow-hidden">
            <VirtualDataTable<SubRuleDisplayRow>
              tableId={`sub-rules-${selectedSubId}`}
              data={filteredRows}
              columns={tableColumns}
              getRowKey={(r) => r.rowKey}
              estimateRowHeight={(r) => (r.status === 'modified' || r.status === 'orphaned' ? 56 : 44)}
              flexColumnId="payload"
              stickyRightColumnId="actions"
              getRowProps={getRowProps}
              emptyContent={
                <Empty
                  description={
                    rows.length === 0
                      ? '该订阅未包含 Clash rules，可点击右上角「新增规则」手动补充'
                      : '没有匹配的订阅规则'
                  }
                />
              }
            />
          </div>
        </>
      )}

      {/* Edit / Add Rule Modal */}
      <Modal
        open={editorOpen}
        title={editingRow ? '编辑订阅规则' : '新增订阅规则'}
        width={560}
        confirmLoading={saving}
        onOk={() => void handleSaveEditor()}
        onCancel={() => setEditorOpen(false)}
        footer={
          <div className="flex items-center justify-between gap-2 w-full">
            <div>
              {editingRow && (editingRow.status === 'modified' || editingRow.status === 'disabled') && (
                <Button
                  type="text"
                  icon={<RotateCcw className="w-3.5 h-3.5" />}
                  onClick={async () => {
                    await handleRevertRow(editingRow);
                    setEditorOpen(false);
                  }}
                >
                  还原为原始规则
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button onClick={() => setEditorOpen(false)}>取消</Button>
              <Button type="primary" loading={saving} onClick={() => void handleSaveEditor()}>
                保存到差异文件
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {editingRow && editingRow.origRule && (
            <div
              className="rounded-[8px] border px-3 py-2 text-xs"
              style={{
                borderColor: token.colorBorderSecondary,
                backgroundColor: token.colorFillQuaternary,
              }}
            >
              <div className="text-[11px] mb-0.5" style={{ color: token.colorTextTertiary }}>
                订阅原始规则
              </div>
              <div className="font-mono break-all select-text" style={{ color: token.colorTextSecondary }}>
                {editingRow.origRule}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="text-xs font-medium mb-1.5">规则类型</div>
              <Select
                className="w-full"
                value={ruleType}
                onChange={(val) => {
                  setRuleType(val);
                  syncRawFromFields(val, val === 'MATCH' ? '' : rulePayload, ruleTarget, ruleParams);
                }}
                options={ruleTypeSelectOptions}
              />
            </div>
            <div>
              <div className="text-xs font-medium mb-1.5">策略目标</div>
              <Select
                className="w-full"
                value={customTargetMode ? CUSTOM_TARGET_SENTINEL : ruleTarget}
                onChange={(val) => {
                  if (val === CUSTOM_TARGET_SENTINEL) {
                    setCustomTargetMode(true);
                  } else {
                    setCustomTargetMode(false);
                    setRuleTarget(val);
                    syncRawFromFields(ruleType, rulePayload, val, ruleParams);
                  }
                }}
                options={targetSelectOptions}
              />
            </div>
          </div>

          {customTargetMode && (
            <div>
              <div className="text-xs font-medium mb-1.5">自定义目标名称</div>
              <Input
                value={ruleTarget}
                onChange={(e) => {
                  const val = e.target.value;
                  setRuleTarget(val);
                  syncRawFromFields(ruleType, rulePayload, val, ruleParams);
                }}
                placeholder="例如：DIRECT、REJECT 或订阅内的代理组名称"
              />
            </div>
          )}

          {ruleType !== 'MATCH' && (
            <div>
              <div className="text-xs font-medium mb-1.5">匹配内容 (Payload)</div>
              <Input
                value={rulePayload}
                onChange={(e) => {
                  const val = e.target.value;
                  setRulePayload(val);
                  syncRawFromFields(ruleType, val, ruleTarget, ruleParams);
                }}
                placeholder="例如：openai.com、192.168.0.0/16、CN"
                className="font-mono"
              />
            </div>
          )}

          <div>
            <div className="text-xs font-medium mb-1.5">附加参数（可选）</div>
            <Input
              value={ruleParams}
              onChange={(e) => {
                const val = e.target.value;
                setRuleParams(val);
                syncRawFromFields(ruleType, rulePayload, ruleTarget, val);
              }}
              placeholder="例如：no-resolve（多个参数以逗号分隔）"
              className="font-mono"
            />
          </div>

          {(!editingRow || editingRow.status === 'added') && (
            <div>
              <div className="text-xs font-medium mb-1.5">插入位置</div>
              <Segmented
                block
                value={addPosition}
                onChange={(v) => setAddPosition(v as 'top' | 'before-match' | 'bottom')}
                options={[
                  { value: 'top', label: '顶部优先' },
                  { value: 'before-match', label: 'MATCH 之前' },
                  { value: 'bottom', label: '列表底部' },
                ]}
              />
            </div>
          )}

          <div>
            <div className="text-xs font-medium mb-1.5">完整 Clash 规则（支持直接编辑）</div>
            <Input
              value={rawRule}
              onChange={(e) => handleRawRuleChange(e.target.value)}
              placeholder="DOMAIN-SUFFIX,openai.com,DIRECT"
              className="font-mono text-xs"
            />
          </div>
        </div>
      </Modal>

      {/* Raw Diff JSON Viewer Modal */}
      <Modal
        open={diffViewerOpen}
        title="差异修改文件内容"
        width={620}
        onCancel={() => setDiffViewerOpen(false)}
        footer={
          <div className="flex items-center justify-between w-full">
            <span className="text-xs font-mono truncate max-w-[420px]" style={{ color: token.colorTextSecondary }}>
              {patchFilePath || '差异文件'}
            </span>
            <Button onClick={() => setDiffViewerOpen(false)}>关闭</Button>
          </div>
        }
      >
        <pre
          className="rounded-[8px] border p-3 text-xs font-mono overflow-auto max-h-[55vh] m-0 select-text"
          style={{
            borderColor: token.colorBorderSecondary,
            backgroundColor: token.colorFillQuaternary,
            color: token.colorText,
          }}
        >
          {JSON.stringify(activePatch, null, 2)}
        </pre>
      </Modal>
    </div>
  );
};

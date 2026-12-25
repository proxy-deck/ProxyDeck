import React, { useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, Input, InputNumber, Modal, Select, Tag, useThemeToken } from '../components/ui';
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X } from 'lucide-react';
import type { ProxyGroup, ProxyNode } from '../types';
import { latencyColorClass, protocolColor } from '../utils/format';

type CandidateSortKey = 'latency-asc' | 'name-asc' | 'name-desc' | 'protocol' | 'source';

interface ProxyGroupModalProps {
  open: boolean;
  editing: ProxyGroup | null;
  proxies: ProxyNode[];
  sourceOptions: { name: string; count: number }[];
  defaultTestUrl: string;
  testUrls: string[];
  onCancel: () => void;
  onSave: (grp: ProxyGroup) => Promise<void>;
}

export const ProxyGroupModal: React.FC<ProxyGroupModalProps> = ({
  open,
  editing,
  proxies,
  sourceOptions,
  defaultTestUrl,
  testUrls,
  onCancel,
  onSave,
}) => {
  const { token } = useThemeToken();
  const [name, setName] = useState('');
  const [remark, setRemark] = useState('');
  const [mode, setMode] = useState<'load-balance' | 'chain'>('load-balance');
  const [strategy, setStrategy] = useState('lowest-latency');
  const [probeIntervalSec, setProbeIntervalSec] = useState(300);
  const [probeUrl, setProbeUrl] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState<CandidateSortKey>('latency-asc');
  const [saving, setSaving] = useState(false);

  const urlOptions = useMemo(() => {
    const list = Array.from(
      new Set([defaultTestUrl, ...testUrls, editing?.probeUrl || ''].filter(Boolean))
    );
    return list.map((url) => ({
      value: url,
      label: url,
    }));
  }, [defaultTestUrl, testUrls, editing?.probeUrl]);

  useEffect(() => {
    if (open) {
      setSearch('');
      setSourceFilter('ALL');
      setSortBy('latency-asc');
      if (editing) {
        setName(editing.name);
        setRemark(editing.remark || '');
        setMode(editing.mode === 'chain' ? 'chain' : 'load-balance');
        setStrategy(editing.strategy || 'round-robin');
        setProbeIntervalSec(
          editing.probeIntervalSec !== undefined ? editing.probeIntervalSec : 300
        );
        setProbeUrl(editing.probeUrl || defaultTestUrl);
        setMembers([...editing.members]);
      } else {
        setName('');
        setRemark('');
        setMode('load-balance');
        setStrategy('lowest-latency');
        setProbeIntervalSec(300);
        setProbeUrl(defaultTestUrl);
        setMembers([]);
      }
    }
  }, [open, editing, defaultTestUrl]);

  const candidates = useMemo(() => {
    if (!open) return [];
    const q = search.trim().toLowerCase();
    const filtered = proxies.filter((p) => {
      const okSrc = sourceFilter === 'ALL' || p.source === sourceFilter;
      const okQ =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.host.toLowerCase().includes(q) ||
        p.protocol.toLowerCase().includes(q) ||
        p.source.toLowerCase().includes(q);
      return okSrc && okQ;
    });

    const latencyRank = (ms: number) => {
      if (ms > 0) return ms;
      if (ms === 0) return 999_999;
      return 1_000_000;
    };

    return [...filtered].sort((a, b) => {
      switch (sortBy) {
        case 'latency-asc': {
          const diff = latencyRank(a.latency) - latencyRank(b.latency);
          return diff !== 0 ? diff : a.name.localeCompare(b.name, 'zh-CN');
        }
        case 'name-asc':
          return a.name.localeCompare(b.name, 'zh-CN');
        case 'name-desc':
          return b.name.localeCompare(a.name, 'zh-CN');
        case 'protocol': {
          const diff = a.protocol.localeCompare(b.protocol);
          return diff !== 0 ? diff : a.name.localeCompare(b.name, 'zh-CN');
        }
        case 'source': {
          const diff = a.source.localeCompare(b.source, 'zh-CN');
          return diff !== 0 ? diff : a.name.localeCompare(b.name, 'zh-CN');
        }
      }
    });
  }, [open, proxies, search, sourceFilter, sortBy]);

  const toggleMember = (id: string) => {
    setMembers((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const moveMember = (idx: number, dir: number) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= members.length) return;
    setMembers((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const handleOk = async () => {
    setSaving(true);
    try {
      const isLowestLatency = mode === 'load-balance' && strategy === 'lowest-latency';
      await onSave({
        id: editing?.id || '',
        name: name.trim(),
        mode,
        strategy,
        members,
        remark: remark.trim(),
        probeIntervalSec: isLowestLatency ? Math.max(0, Number(probeIntervalSec) || 0) : 0,
        probeMethod: 'http',
        probeUrl: isLowestLatency ? probeUrl.trim() : '',
        toleranceMs: 0,
      });
    } finally {
      setSaving(false);
    }
  };

  const showHealthCheck = mode === 'load-balance' && strategy === 'lowest-latency';
  const proxyMap = useMemo(() => {
    const m = new Map<string, ProxyNode>();
    proxies.forEach((p) => m.set(p.id, p));
    return m;
  }, [proxies]);

  const allCandidatesSelected =
    candidates.length > 0 && candidates.every((c) => members.includes(c.id));

  return (
    <Modal
      open={open}
      title={editing ? '编辑代理组' : '新建代理组'}
      okText="保存代理组"
      cancelText="取消"
      okButtonProps={{ disabled: !name.trim() || members.length < 2 }}
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={handleOk}
      width={720}
      centered
      destroyOnHidden
      styles={{
        container: {
          display: 'flex',
          flexDirection: 'column',
          maxHeight: 'calc(100vh - 32px)',
        },
        body: {
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
        },
      }}
    >
      <div className="space-y-4 mt-3 text-xs">
        {/* Basic Info */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="mb-1 opacity-75">代理组名称 *</div>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：香港自动优选"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">备注说明</div>
            <Input
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              placeholder="可选"
            />
          </div>
        </div>

        {/* Mode */}
        <div>
          <div className="mb-1.5 opacity-75">组内工作模式 *</div>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setMode('load-balance')}
              style={{
                borderColor: mode === 'load-balance' ? token.colorPrimary : token.colorBorder,
                backgroundColor: mode === 'load-balance' ? `${token.colorPrimary}12` : token.colorBgContainer,
              }}
              className="p-3 rounded-[6px] border text-left transition-all cursor-pointer"
            >
              <div className="font-medium" style={{ color: token.colorText }}>
                负载均衡 (Load Balance)
              </div>
              <div className="text-[11px] opacity-65 mt-0.5">在多个节点间分摊连接并自动容错</div>
            </button>
            <button
              type="button"
              onClick={() => setMode('chain')}
              style={{
                borderColor: mode === 'chain' ? '#722ed1' : token.colorBorder,
                backgroundColor: mode === 'chain' ? 'rgba(114,46,209,0.08)' : token.colorBgContainer,
              }}
              className="p-3 rounded-[6px] border text-left transition-all cursor-pointer"
            >
              <div className="font-medium" style={{ color: token.colorText }}>
                链式代理 (Chain)
              </div>
              <div className="text-[11px] opacity-65 mt-0.5">按顺序多跳中转：本机 → 节点1 → 节点2</div>
            </button>
          </div>
        </div>

        {/* Strategy */}
        {mode === 'load-balance' && (
          <div>
            <div className="mb-1 opacity-75">负载均衡策略</div>
            <Select
              className="w-full"
              value={strategy}
              onChange={setStrategy}
              options={[
                { value: 'lowest-latency', label: '最低延迟 (Lowest-Latency)' },
                { value: 'round-robin', label: '轮询 (Round-Robin)' },
                { value: 'least-conn', label: '最少连接 (Least-Conn)' },
                { value: 'random', label: '随机 (Random)' },
              ]}
            />
          </div>
        )}

        {/* Simple Health Check Row */}
        {showHealthCheck && (
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-8">
              <div className="mb-1 opacity-75">检测 URL（在「设置」中管理列表）</div>
              <Select
                className="w-full font-mono"
                value={probeUrl || defaultTestUrl}
                onChange={setProbeUrl}
                options={urlOptions}
              />
            </div>
            <div className="col-span-4">
              <div className="mb-1 opacity-75">检测间隔（秒，0 为手动）</div>
              <InputNumber
                min={0}
                max={86400}
                value={probeIntervalSec}
                onChange={(v) => setProbeIntervalSec(Number(v) || 0)}
                className="w-full font-mono"
              />
            </div>
          </div>
        )}

        {/* Selected Members (compact) */}
        {members.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="opacity-75">
                {mode === 'chain'
                  ? `链式顺序（已选 ${members.length} 个）`
                  : `已选节点（${members.length} 个）`}
              </span>
              <button
                type="button"
                onClick={() => setMembers([])}
                className="text-[11px] text-[#ff4d4f] cursor-pointer hover:underline"
              >
                清空已选
              </button>
            </div>
            {mode === 'chain' ? (
              <div
                className="space-y-1 max-h-32 overflow-y-auto p-1.5 rounded-[6px] border"
                style={{
                  backgroundColor: token.colorFillAlter,
                  borderColor: token.colorBorderSecondary,
                }}
              >
                {members.map((id, idx) => {
                  const p = proxyMap.get(id);
                  if (!p) return null;
                  return (
                    <div
                      key={id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1 rounded border"
                      style={{
                        backgroundColor: token.colorBgContainer,
                        borderColor: token.colorBorderSecondary,
                      }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[11px] font-mono opacity-55 w-5">#{idx + 1}</span>
                        <span className="truncate font-medium">{p.name}</span>
                        <Tag color={protocolColor(p.protocol)} style={{ margin: 0 }}>
                          {p.protocol}
                        </Tag>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <Button
                          type="text"
                          size="small"
                          disabled={idx === 0}
                          icon={<ArrowUp className="w-3 h-3" />}
                          onClick={() => moveMember(idx, -1)}
                        />
                        <Button
                          type="text"
                          size="small"
                          disabled={idx === members.length - 1}
                          icon={<ArrowDown className="w-3 h-3" />}
                          onClick={() => moveMember(idx, 1)}
                        />
                        <Button
                          type="text"
                          danger
                          size="small"
                          icon={<X className="w-3 h-3" />}
                          onClick={() => toggleMember(id)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-2 rounded-[6px] border"
                style={{
                  backgroundColor: token.colorFillAlter,
                  borderColor: token.colorBorderSecondary,
                }}
              >
                {members.map((id) => {
                  const p = proxyMap.get(id);
                  if (!p) return null;
                  return (
                    <Tag
                      key={id}
                      closable
                      onClose={(e) => {
                        e.preventDefault();
                        toggleMember(id);
                      }}
                      style={{ margin: 0 }}
                    >
                      {p.name}
                    </Tag>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Candidate Node List */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="opacity-75">选择成员节点（至少选 2 个）</span>
            <span className="text-[11px] opacity-60 tabular-nums">
              筛选结果 {candidates.length} / {proxies.length}
            </span>
          </div>

          <div className="flex gap-2">
            <Input
              prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索节点名、主机、协议..."
              allowClear
              className="flex-1 min-w-0"
            />
            <Button
              className="shrink-0"
              type={search.trim() ? 'primary' : 'default'}
              disabled={candidates.length === 0}
              onClick={() => {
                if (allCandidatesSelected) {
                  const removeSet = new Set(candidates.map((c) => c.id));
                  setMembers((prev) => prev.filter((id) => !removeSet.has(id)));
                } else {
                  setMembers((prev) =>
                    Array.from(new Set([...prev, ...candidates.map((p) => p.id)]))
                  );
                }
              }}
            >
              {allCandidatesSelected ? '取消全选' : '全选当前'}
            </Button>
            <Select
              className="w-36 shrink-0"
              value={sourceFilter}
              onChange={setSourceFilter}
              options={[
                { value: 'ALL', label: `全部来源 (${proxies.length})` },
                ...sourceOptions.map((o) => ({ value: o.name, label: `${o.name} (${o.count})` })),
              ]}
            />
            <Select
              className="w-32 shrink-0"
              value={sortBy}
              onChange={setSortBy}
              suffixIcon={<ArrowUpDown className="w-3 h-3 opacity-55" />}
              options={[
                { value: 'latency-asc', label: '延迟从低到高' },
                { value: 'name-asc', label: '名称 A → Z' },
                { value: 'name-desc', label: '名称 Z → A' },
                { value: 'protocol', label: '按协议排序' },
                { value: 'source', label: '按来源排序' },
              ]}
            />
          </div>

          <div
            className="max-h-60 overflow-y-auto divide-y rounded-[6px] border"
            style={{ borderColor: token.colorBorder, backgroundColor: token.colorBgContainer }}
          >
            {candidates.map((p) => {
              const checked = members.includes(p.id);
              return (
                <div
                  key={p.id}
                  onClick={() => toggleMember(p.id)}
                  className="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: checked ? `${token.colorPrimary}12` : 'transparent',
                    borderColor: token.colorBorderSecondary,
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Checkbox checked={checked} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{p.name}</span>
                        <Tag color={protocolColor(p.protocol)} style={{ margin: 0 }}>
                          {p.protocol}
                        </Tag>
                      </div>
                      <div className="text-[11px] opacity-55 font-mono truncate">
                        {p.source} · {p.host}:{p.port}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`font-mono text-[11px] tabular-nums shrink-0 ${latencyColorClass(p.latency)}`}
                  >
                    {p.latency > 0 ? `${p.latency} ms` : p.latency < 0 ? '超时' : '—'}
                  </span>
                </div>
              );
            })}
            {candidates.length === 0 && (
              <div className="py-8 text-center text-xs opacity-50">未找到匹配的节点</div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};

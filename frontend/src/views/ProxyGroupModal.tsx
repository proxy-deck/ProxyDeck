import React, { useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, Input, Modal, Select, Tag, theme } from 'antd';
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';
import type { ProxyGroup, ProxyNode } from '../types';
import { latencyColorClass, protocolColor } from '../utils/format';

interface ProxyGroupModalProps {
  open: boolean;
  editing: ProxyGroup | null;
  proxies: ProxyNode[];
  sourceOptions: { name: string; count: number }[];
  onCancel: () => void;
  onSave: (grp: ProxyGroup) => Promise<void>;
}

export const ProxyGroupModal: React.FC<ProxyGroupModalProps> = ({
  open,
  editing,
  proxies,
  sourceOptions,
  onCancel,
  onSave,
}) => {
  const { token } = theme.useToken();
  const [name, setName] = useState('');
  const [remark, setRemark] = useState('');
  const [mode, setMode] = useState<'load-balance' | 'chain'>('load-balance');
  const [strategy, setStrategy] = useState('lowest-latency');
  const [members, setMembers] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setSearch('');
      setSourceFilter('ALL');
      if (editing) {
        setName(editing.name);
        setRemark(editing.remark || '');
        setMode(editing.mode === 'chain' ? 'chain' : 'load-balance');
        setStrategy(editing.strategy || 'round-robin');
        setMembers([...editing.members]);
      } else {
        setName('');
        setRemark('');
        setMode('load-balance');
        setStrategy('lowest-latency');
        setMembers(proxies.slice(0, 2).map((p) => p.id));
      }
    }
  }, [open, editing, proxies]);

  const candidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return proxies.filter((p) => {
      const okSrc = sourceFilter === 'ALL' || p.source === sourceFilter;
      const okQ =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.host.toLowerCase().includes(q) ||
        p.protocol.toLowerCase().includes(q) ||
        p.source.toLowerCase().includes(q);
      return okSrc && okQ;
    });
  }, [proxies, search, sourceFilter]);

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
      await onSave({
        id: editing?.id || '',
        name: name.trim(),
        mode,
        strategy,
        members,
        remark: remark.trim(),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editing ? '编辑代理组' : '新建代理组'}
      okText="保存代理组"
      cancelText="取消"
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={handleOk}
      width={620}
      destroyOnHidden
    >
      <div className="space-y-4 mt-3 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <div className="mb-1 opacity-75">代理组名称 *</div>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：北美负载均衡组" />
          </div>
          <div>
            <div className="mb-1 opacity-75">备注说明</div>
            <Input value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="可选用途说明" />
          </div>
        </div>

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

        {mode === 'load-balance' && (
          <div>
            <div className="mb-1 opacity-75">负载均衡策略</div>
            <Select
              className="w-full"
              value={strategy}
              onChange={setStrategy}
              options={[
                { value: 'round-robin', label: '轮询 (Round-Robin)' },
                { value: 'least-conn', label: '最少连接 (Least-Conn)' },
                { value: 'lowest-latency', label: '最低延迟 (Lowest-Latency)' },
                { value: 'random', label: '随机 (Random)' },
              ]}
            />
          </div>
        )}

        {members.length > 0 && (
          <div>
            <div className="mb-1.5 opacity-75">
              {mode === 'chain'
                ? `链式转发顺序（已选 ${members.length} 个，可上下调整）`
                : `已选成员节点（${members.length} 个）`}
            </div>
            <div
              className="space-y-1.5 max-h-36 overflow-y-auto p-2 rounded-[6px] border"
              style={{ backgroundColor: token.colorFillAlter, borderColor: token.colorBorderSecondary }}
            >
              {members.map((id, idx) => {
                const p = proxies.find((item) => item.id === id);
                if (!p) return null;
                return (
                  <div
                    key={id}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded border"
                    style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[11px] font-mono opacity-60 w-6">
                        {mode === 'chain' ? `#${idx + 1}` : '•'}
                      </span>
                      <span className="truncate font-medium">{p.name}</span>
                      <Tag color={protocolColor(p.protocol)} style={{ margin: 0 }}>
                        {p.protocol}
                      </Tag>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {mode === 'chain' && (
                        <>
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
                        </>
                      )}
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
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="opacity-75">从代理池勾选成员节点（至少选 2 个）</span>
            <div className="flex items-center gap-2 text-[11px]">
              <span className="opacity-60 tabular-nums">
                显示 {candidates.length} / {proxies.length}
              </span>
              <button
                type="button"
                onClick={() => setMembers((prev) => Array.from(new Set([...prev, ...candidates.map((p) => p.id)])))}
                className="text-[#1677ff] cursor-pointer"
              >
                全选当前
              </button>
              {members.length > 0 && (
                <button type="button" onClick={() => setMembers([])} className="text-[#ff4d4f] cursor-pointer">
                  清空已选
                </button>
              )}
            </div>
          </div>

          <div className="flex gap-2">
            <Input
              prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索节点名、主机、协议..."
              allowClear
            />
            <Select
              className="w-48 shrink-0"
              value={sourceFilter}
              onChange={setSourceFilter}
              options={[
                { value: 'ALL', label: `全部来源 (${proxies.length})` },
                ...sourceOptions.map((o) => ({ value: o.name, label: `${o.name} (${o.count})` })),
              ]}
            />
          </div>

          <div
            className="max-h-48 overflow-y-auto divide-y rounded-[6px] border"
            style={{ borderColor: token.colorBorder, backgroundColor: token.colorBgContainer }}
          >
            {candidates.map((p) => {
              const checked = members.includes(p.id);
              return (
                <div
                  key={p.id}
                  onClick={() => toggleMember(p.id)}
                  className="flex items-center justify-between px-3 py-2 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: checked ? `${token.colorPrimary}12` : 'transparent',
                    borderColor: token.colorBorderSecondary,
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Checkbox checked={checked} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate">{p.name}</span>
                        <Tag color={protocolColor(p.protocol)} style={{ margin: 0 }}>
                          {p.protocol}
                        </Tag>
                      </div>
                      <div className="text-[10px] opacity-60 font-mono truncate">
                        {p.source} · {p.host}:{p.port}
                      </div>
                    </div>
                  </div>
                  <span className={`font-mono text-[11px] shrink-0 ml-2 ${latencyColorClass(p.latency)}`}>
                    {p.latency > 0 ? `${p.latency} ms` : p.latency < 0 ? '超时' : '—'}
                  </span>
                </div>
              );
            })}
            {candidates.length === 0 && (
              <div className="py-6 text-center text-xs opacity-50">未找到匹配的节点</div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};

import React, { useMemo, useState } from 'react';
import { Button, Card, Empty, Input, Select, Tag, theme } from 'antd';
import { EyeOff, Plus, Search, Trash2 } from 'lucide-react';
import type { ConnectionLog } from '../types';
import { sortRows, useTableSort } from '../utils/sort';
import { SortHeader } from '../components/SortHeader';

type LogSortKey = 'time' | 'process' | 'destination' | 'action' | 'reason';

interface LogsViewProps {
  logs: ConnectionLog[];
  onClearLogs: () => Promise<void>;
  onQuickAddRule: (log: ConnectionLog, mode: 'PROCESS' | 'DOMAIN') => void;
}

export const LogsView: React.FC<LogsViewProps> = ({ logs, onClearLogs, onQuickAddRule }) => {
  const { token } = theme.useToken();
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [hiddenProcesses, setHiddenProcesses] = useState<Set<string>>(() => new Set());
  const { sort, onSort } = useTableSort<LogSortKey>('time', 'desc');

  const blockedCount = useMemo(() => logs.filter((l) => l.action === 'REJECT').length, [logs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((l) => {
      if (hiddenProcesses.has(l.process)) return false;
      const okAction =
        actionFilter === 'ALL' ||
        (actionFilter === 'REJECT' && l.action === 'REJECT') ||
        (actionFilter === 'ALLOW' && l.action !== 'REJECT');
      const okQ =
        !q ||
        l.process.toLowerCase().includes(q) ||
        l.domain.toLowerCase().includes(q) ||
        l.reason.toLowerCase().includes(q);
      return okAction && okQ;
    });
  }, [logs, actionFilter, search, hiddenProcesses]);

  const hideProcess = (processName: string) => {
    setHiddenProcesses((prev) => {
      if (prev.has(processName)) return prev;
      const next = new Set(prev);
      next.add(processName);
      return next;
    });
  };

  const clearHiddenProcesses = () => {
    setHiddenProcesses(new Set());
  };

  const sorted = useMemo(
    () =>
      sortRows<ConnectionLog, LogSortKey>(filtered, sort, (l, key) => {
        switch (key) {
          case 'time':
            return l.time;
          case 'process':
            return `${l.process}:${String(l.pid).padStart(8, '0')}`;
          case 'destination':
            return `${l.domain}:${String(l.port).padStart(5, '0')}`;
          case 'action':
            return l.action;
          case 'reason':
            return l.reason;
        }
      }),
    [filtered, sort]
  );

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            连接日志
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            追踪已放行与已阻断（REJECT）的连接及命中原因；若某个程序因兜底被拦截，可一键补充规则
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Tag color="red" style={{ margin: 0 }}>
            阻断 {blockedCount} 条
          </Tag>
          <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={logs.length === 0} onClick={onClearLogs}>
            清空日志
          </Button>
        </div>
      </div>

      <Card
        className="flex-1 min-h-0 flex flex-col"
        title={`历史连接记录 (${filtered.length})`}
        extra={
          <div className="flex items-center gap-2 flex-nowrap shrink-0">
            {hiddenProcesses.size > 0 && (
              <Button
                type="link"
                size="small"
                onClick={clearHiddenProcesses}
                style={{ paddingInline: 2 }}
                title={`取消隐藏 ${hiddenProcesses.size} 个进程`}
              >
                取消隐藏 ({hiddenProcesses.size})
              </Button>
            )}
            <Input
              prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索进程、域名或阻断原因..."
              allowClear
              style={{ width: 224 }}
            />
            <Select
              value={actionFilter}
              onChange={setActionFilter}
              style={{ width: 224 }}
              options={[
                { value: 'ALL', label: `全部状态 (${logs.length})` },
                { value: 'REJECT', label: `仅阻断 / REJECT (${blockedCount})` },
                { value: 'ALLOW', label: `已放行 / PROXY / DIRECT (${logs.length - blockedCount})` },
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
        <div className="flex-1 min-h-0 overflow-auto">
          <table className="w-full table-fixed text-left border-collapse text-[13px]">
            <colgroup>
              <col style={{ width: '9%' }} />
              <col style={{ width: '17%' }} />
              <col style={{ width: '22%' }} />
              <col style={{ width: '11%' }} />
              <col style={{ width: '26%' }} />
              <col style={{ width: '15%' }} />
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
                <SortHeader column="time" sort={sort} onSort={onSort} className="py-3 px-4">时间</SortHeader>
                <SortHeader column="process" sort={sort} onSort={onSort} className="py-3 px-3">进程 / PID</SortHeader>
                <SortHeader column="destination" sort={sort} onSort={onSort} className="py-3 px-3">目标地址</SortHeader>
                <SortHeader column="action" sort={sort} onSort={onSort} className="py-3 px-3">动作</SortHeader>
                <SortHeader column="reason" sort={sort} onSort={onSort} className="py-3 px-3">原因 / 命中规则</SortHeader>
                <th className="py-3 px-4 text-right">一键加规则</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((log) => {
                const isRejected = log.action === 'REJECT';
                return (
                  <tr
                    key={log.id}
                    className="border-b transition-colors group"
                    style={{
                      borderColor: token.colorBorderSecondary,
                      backgroundColor: isRejected ? 'rgba(255,77,79,0.06)' : 'transparent',
                    }}
                  >
                    <td className="py-3 px-4 font-mono text-xs opacity-60 tabular-nums whitespace-nowrap">{log.time}</td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-1.5 min-w-0 font-mono text-xs font-medium">
                        <span className="min-w-0 flex-1 truncate" title={log.process}>
                          {log.process}
                        </span>
                        <button
                          type="button"
                          onClick={() => hideProcess(log.process)}
                          title={`隐藏进程「${log.process}」`}
                          aria-label={`隐藏进程 ${log.process}`}
                          className="inline-flex items-center justify-center rounded p-0.5 opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity shrink-0"
                          style={{ color: 'inherit', background: 'none', border: 0 }}
                        >
                          <EyeOff className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[11px] opacity-60 tabular-nums">PID {log.pid}</span>
                        <Tag
                          color={log.protocol === 'TCP' ? 'blue' : 'purple'}
                          style={{ margin: 0, fontSize: 10, lineHeight: '15px', paddingInline: 4, height: 16 }}
                        >
                          {log.protocol}
                        </Tag>
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-mono text-xs truncate" title={`${log.domain}:${log.port}`}>
                        {log.domain}:{log.port}
                      </div>
                      <div className="text-[11px] font-mono opacity-60 truncate" title={log.ip}>{log.ip}</div>
                    </td>
                    <td className="py-3 px-3">
                      {isRejected ? (
                        <Tag color="red" style={{ margin: 0 }}>
                          REJECT · 阻断
                        </Tag>
                      ) : log.action === 'DIRECT' ? (
                        <Tag color="green" style={{ margin: 0 }}>
                          DIRECT · 直连
                        </Tag>
                      ) : (
                        <Tag color="blue" style={{ margin: 0 }}>
                          PROXY · 代理
                        </Tag>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-1.5 text-xs min-w-0">
                        {log.reasonType === 'FALLBACK' && (
                          <Tag color="orange" style={{ margin: 0, flexShrink: 0 }}>
                            Fallback
                          </Tag>
                        )}
                        <span
                          className={`truncate ${isRejected ? 'text-[#cf1322]' : ''}`}
                          style={!isRejected ? { color: token.colorTextSecondary } : undefined}
                          title={log.reason}
                        >
                          {log.reason}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          size="small"
                          type={isRejected ? 'primary' : 'default'}
                          icon={<Plus className="w-3 h-3" />}
                          onClick={() => onQuickAddRule(log, 'PROCESS')}
                        >
                          按进程
                        </Button>
                        <Button size="small" onClick={() => onQuickAddRule(log, 'DOMAIN')}>
                          按域名
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10">
                    <Empty description="当前没有符合筛选条件的连接日志" />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
};

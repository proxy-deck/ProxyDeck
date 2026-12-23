import React, { useMemo, useState } from 'react';
import { Button, Card, Empty, Input, Select, Tag, theme } from 'antd';
import { Plus, Search, Trash2 } from 'lucide-react';
import type { ConnectionLog } from '../types';

interface LogsViewProps {
  logs: ConnectionLog[];
  onClearLogs: () => Promise<void>;
  onQuickAddRule: (log: ConnectionLog, mode: 'PROCESS' | 'DOMAIN') => void;
}

export const LogsView: React.FC<LogsViewProps> = ({ logs, onClearLogs, onQuickAddRule }) => {
  const { token } = theme.useToken();
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('ALL');

  const blockedCount = useMemo(() => logs.filter((l) => l.action === 'REJECT').length, [logs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((l) => {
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
  }, [logs, actionFilter, search]);

  return (
    <div className="space-y-4 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3">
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
        title={`历史连接记录 (${filtered.length})`}
        extra={
          <div className="flex items-center gap-2 flex-nowrap shrink-0">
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
                <th className="py-3 px-4 w-24">时间</th>
                <th className="py-3 px-3 w-48">进程 / PID</th>
                <th className="py-3 px-3">目标地址</th>
                <th className="py-3 px-3 w-32">动作</th>
                <th className="py-3 px-3">原因 / 命中规则</th>
                <th className="py-3 px-4 w-48 text-right">一键加规则</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((log) => {
                const isRejected = log.action === 'REJECT';
                return (
                  <tr
                    key={log.id}
                    className="border-b transition-colors"
                    style={{
                      borderColor: token.colorBorderSecondary,
                      backgroundColor: isRejected ? 'rgba(255,77,79,0.06)' : 'transparent',
                    }}
                  >
                    <td className="py-3 px-4 font-mono text-xs opacity-60 tabular-nums">{log.time}</td>
                    <td className="py-3 px-3">
                      <div className="font-mono text-xs font-medium">{log.process}</div>
                      <div className="text-[11px] opacity-60 tabular-nums">
                        PID {log.pid} · {log.protocol}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-mono text-xs">
                        {log.domain}:{log.port}
                      </div>
                      <div className="text-[11px] font-mono opacity-60">{log.ip}</div>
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
                      <div className="flex items-center gap-1.5 flex-wrap text-xs">
                        {log.reasonType === 'FALLBACK' && (
                          <Tag color="orange" style={{ margin: 0 }}>
                            Fallback
                          </Tag>
                        )}
                        <span className={isRejected ? 'text-[#cf1322]' : ''} style={!isRejected ? { color: token.colorTextSecondary } : undefined}>
                          {log.reason}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right">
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

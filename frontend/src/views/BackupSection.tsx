import React, { useCallback, useEffect, useState } from 'react';
import { Switch, useApp, useThemeToken } from '../components/ui';
import { ChevronRight, Clock, Cloud, CloudUpload, Server } from 'lucide-react';
import type { BackupEnvironmentInfo, BackupTarget } from '../types';
import { api, isWailsRuntime } from '../api/client';
import { BackupModal } from './BackupModal';

interface BackupSectionProps {
  primaryColor: string;
  onConfigRestored: () => Promise<void>;
}

const FALLBACK_TARGETS: BackupTarget[] = [
  {
    id: 'icloud-default',
    name: 'iCloud',
    provider: 'icloud',
    enabled: false,
    autoSync: false,
    configured: false,
    icloudSubdir: 'ProxyDeck/backups',
    keepCount: 10,
  },
  {
    id: 's3-default',
    name: 'S3 兼容存储',
    provider: 's3',
    enabled: false,
    autoSync: false,
    configured: false,
    s3Region: 'auto',
    s3Prefix: 'proxydeck/backups',
    s3PathStyle: true,
    keepCount: 10,
  },
];

function formatSyncTime(target: BackupTarget): string {
  if (!target.lastSyncAt) {
    return '从未同步';
  }
  const d = new Date(target.lastSyncAt);
  if (Number.isNaN(d.getTime())) {
    return target.lastSyncAt;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const ts = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  if (target.lastSyncAction === 'uploaded') return `${ts}（已上传）`;
  if (target.lastSyncAction === 'restored') return `${ts}（已还原）`;
  if (target.lastSyncAction === 'error') return `${ts}（同步失败）`;
  return ts;
}

function getSubtitle(target: BackupTarget): string {
  if (target.provider === 'icloud') {
    const dir = target.icloudSubdir || 'ProxyDeck/backups';
    return `iCloud Drive · ${dir}`;
  }
  if (!target.configured) {
    return 'AWS S3, 腾讯云 COS, R2, MinIO, ...';
  }
  if (target.s3Bucket) {
    try {
      const host = target.s3Endpoint ? new URL(target.s3Endpoint.includes('://') ? target.s3Endpoint : `https://${target.s3Endpoint}`).host : '';
      return host ? `${target.s3Bucket} · ${host}` : target.s3Bucket;
    } catch {
      return target.s3Bucket;
    }
  }
  return 'S3 兼容对象存储';
}

export const BackupSection: React.FC<BackupSectionProps> = ({ primaryColor, onConfigRestored }) => {
  const { token } = useThemeToken();
  const { message } = useApp();

  const [targets, setTargets] = useState<BackupTarget[]>(FALLBACK_TARGETS);
  const [envInfo, setEnvInfo] = useState<BackupEnvironmentInfo | null>(null);
  const [editingTarget, setEditingTarget] = useState<BackupTarget | null>(null);

  const loadBackupState = useCallback(async () => {
    if (!isWailsRuntime()) return;
    try {
      const [env, list] = await Promise.all([
        api.backup.getEnvironmentInfo(),
        api.backup.listTargets(),
      ]);
      setEnvInfo(env);
      if (list.length > 0) {
        setTargets(list);
      }
    } catch {
      // keep fallback cards visible
    }
  }, []);

  useEffect(() => {
    loadBackupState();
    if (!isWailsRuntime()) return;
    return api.subscribeBackupUpdated((updated) => {
      if (updated.length > 0) {
        setTargets(updated);
      }
    });
  }, [loadBackupState]);

  const handleToggle = async (target: BackupTarget, nextEnabled: boolean) => {
    if (!target.configured) {
      message.warning('请先点击卡片完成配置后再启用');
      setEditingTarget(target);
      return;
    }
    if (!isWailsRuntime()) {
      setTargets((prev) => prev.map((t) => (t.id === target.id ? { ...t, enabled: nextEnabled } : t)));
      return;
    }
    try {
      const list = await api.backup.toggleTarget(target.id, nextEnabled);
      setTargets(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(msg);
    }
  };

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
          <CloudUpload className="w-4 h-4" style={{ color: primaryColor }} />
          配置备份与还原
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {targets.map((target) => {
          const isICloud = target.provider === 'icloud';
          const isEnabled = target.configured && target.enabled;
          const hasError = target.lastSyncAction === 'error' && Boolean(target.lastSyncError);

          return (
            <div
              key={target.id}
              role="button"
              tabIndex={0}
              onClick={() => {
                setEditingTarget(target);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setEditingTarget(target);
                }
              }}
              style={isEnabled ? { borderColor: primaryColor } : undefined}
              className={`group rounded-[12px] border bg-[var(--card)] dark:bg-zinc-900/60 p-4 transition-all cursor-pointer select-none flex flex-col gap-3.5 hover:shadow-sm ${
                isEnabled
                  ? 'border-[var(--primary)] ring-1 ring-[var(--primary)]/15'
                  : 'border-zinc-200/90 dark:border-white/[0.08] hover:border-zinc-300 dark:hover:border-white/[0.16]'
              }`}
            >
              {/* Top row: Icon + Title/Subtitle + Switch/Badge */}
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-[10px] flex items-center justify-center shrink-0 ${
                      isICloud
                        ? 'bg-blue-500/12 text-blue-500 dark:bg-blue-500/20 dark:text-blue-400'
                        : 'bg-amber-500/12 text-amber-500 dark:bg-amber-500/20 dark:text-amber-400'
                    }`}
                  >
                    {isICloud ? <Cloud className="w-5 h-5" /> : <Server className="w-5 h-5" />}
                  </div>
                  <div className="min-w-0 pt-0.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="text-[14px] font-semibold truncate"
                        style={{ color: token.colorText }}
                      >
                        {target.name}
                      </span>
                      {target.autoSync && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/12 text-blue-600 dark:bg-blue-500/25 dark:text-blue-400 shrink-0">
                          自动同步
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[12px] mt-0.5 truncate"
                      style={{ color: token.colorTextSecondary }}
                    >
                      {getSubtitle(target)}
                    </div>
                  </div>
                </div>

                <div
                  className="flex flex-col items-end gap-1.5 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <Switch
                    checked={isEnabled}
                    onChange={(v) => handleToggle(target, v)}
                  />
                  {!target.configured ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-zinc-500/12 text-zinc-600 dark:bg-white/[0.08] dark:text-zinc-400">
                      未配置
                    </span>
                  ) : hasError ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-500/12 text-rose-600 dark:bg-rose-500/20 dark:text-rose-400">
                      同步异常
                    </span>
                  ) : isEnabled ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400">
                      已启用
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-zinc-500/12 text-zinc-600 dark:bg-white/[0.08] dark:text-zinc-400">
                      已停用
                    </span>
                  )}
                </div>
              </div>

              {/* Divider */}
              <div className="border-t border-black/[0.06] dark:border-white/[0.07]" />

              {/* Bottom row: Last sync + Configure > */}
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div
                  className="flex items-center gap-1.5 min-w-0 font-mono"
                  style={{ color: hasError ? '#e11d48' : token.colorTextTertiary }}
                  title={target.lastSyncError || undefined}
                >
                  <Clock className="w-3.5 h-3.5 shrink-0 opacity-80" />
                  <span className="truncate">{formatSyncTime(target)}</span>
                </div>
                <span
                  className="inline-flex items-center gap-0.5 font-medium shrink-0 transition-transform group-hover:translate-x-0.5"
                  style={{ color: token.colorTextSecondary }}
                >
                  配置
                  <ChevronRight className="w-3.5 h-3.5" />
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <BackupModal
        open={editingTarget !== null}
        target={editingTarget}
        envInfo={envInfo}
        onClose={() => setEditingTarget(null)}
        onSaved={(list) => setTargets(list)}
        onRestored={onConfigRestored}
      />
    </section>
  );
};

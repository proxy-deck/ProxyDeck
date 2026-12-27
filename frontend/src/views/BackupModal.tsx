import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Switch,
  Tag,
  useApp,
  useThemeToken,
} from '../components/ui';
import {
  Cloud,
  CloudDownload,
  CloudUpload,
  RefreshCw,
  Server,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { BackupEnvironmentInfo, BackupSnapshotInfo, BackupTarget } from '../types';
import { api, isWailsRuntime } from '../api/client';
import { formatBytes } from '../utils/format';
import { useI18n } from '../i18n';

interface BackupModalProps {
  open: boolean;
  target: BackupTarget | null;
  isNew?: boolean;
  envInfo: BackupEnvironmentInfo | null;
  onClose: () => void;
  onSaved: (targets: BackupTarget[]) => void;
  onRestored: () => Promise<void>;
}

const S3_PRESETS: Array<{
  label: string;
  labelKey?: 'backup.presetCos' | 'backup.presetOss';
  endpoint: string;
  region: string;
  pathStyle: boolean;
}> = [
  { label: 'AWS S3', endpoint: 'https://s3.us-east-1.amazonaws.com', region: 'us-east-1', pathStyle: false },
  { label: 'Cloudflare R2', endpoint: 'https://<account-id>.r2.cloudflarestorage.com', region: 'auto', pathStyle: true },
  { label: 'Tencent COS', labelKey: 'backup.presetCos', endpoint: 'https://cos.ap-guangzhou.myqcloud.com', region: 'ap-guangzhou', pathStyle: false },
  { label: 'Alibaba OSS', labelKey: 'backup.presetOss', endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', region: 'cn-hangzhou', pathStyle: false },
  { label: 'MinIO', endpoint: 'http://127.0.0.1:9000', region: 'us-east-1', pathStyle: true },
];

function formatSnapshotTime(raw?: string): string {
  if (!raw) return '-';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const BackupModal: React.FC<BackupModalProps> = ({
  open,
  target,
  isNew = false,
  envInfo,
  onClose,
  onSaved,
  onRestored,
}) => {
  const { token } = useThemeToken();
  const { message, modal } = useApp();
  const { t } = useI18n();

  const [draft, setDraft] = useState<BackupTarget | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<BackupSnapshotInfo[]>([]);
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const loadReqIdRef = React.useRef(0);

  useEffect(() => {
    if (open && target) {
      setDraft({ ...target });
      setTestStatus(null);
      setSnapshots([]);
    }
  }, [open, target]);

  const loadSnapshots = async (targetId: string) => {
    if (!isWailsRuntime() || !targetId) return;
    const reqId = ++loadReqIdRef.current;
    setLoadingSnapshots(true);
    try {
      const list = await api.backup.listSnapshots(targetId);
      if (loadReqIdRef.current !== reqId) return;
      setSnapshots(list);
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      const msg = err instanceof Error ? err.message : String(err);
      message.error(t('backup.listFailed', { error: msg }));
    } finally {
      if (loadReqIdRef.current === reqId) {
        setLoadingSnapshots(false);
      }
    }
  };

  useEffect(() => {
    if (open && draft?.configured && !isNew) {
      loadSnapshots(draft.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draft?.id, draft?.configured, isNew]);

  if (!draft) return null;

  const isICloud = draft.provider === 'icloud';
  const icloudUnavailable = isICloud && envInfo && !envInfo.icloudAvailable;

  const handleTest = async () => {
    if (!isWailsRuntime()) {
      message.info(t('backup.testDesktopOnly'));
      return;
    }
    setTesting(true);
    setTestStatus(null);
    try {
      await api.backup.testTarget(draft);
      setTestStatus({ ok: true, msg: isICloud ? t('backup.icloudOk') : t('backup.s3Ok') });
      message.success(t('backup.testOk'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestStatus({ ok: false, msg });
      message.error(t('backup.testFail', { error: msg }));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!isICloud) {
      if (!draft.s3Bucket?.trim()) {
        message.warning(t('backup.errBucket'));
        return;
      }
      if (!draft.s3AccessKey?.trim() || !draft.s3SecretKey?.trim()) {
        message.warning(t('backup.errKeys'));
        return;
      }
    }
    if (!isWailsRuntime()) {
      message.info(t('backup.saveDesktopOnly'));
      return;
    }
    setSaving(true);
    try {
      const payload: BackupTarget = {
        ...draft,
        id: isNew ? '' : draft.id,
        configured: true,
        enabled: isNew || !draft.configured ? true : draft.enabled,
      };
      const list = await api.backup.saveTarget(payload);
      onSaved(list);
      message.success(t('backup.saved'));
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(t('backup.saveFail', { error: msg }));
    } finally {
      setSaving(false);
    }
  };

  const handleUploadNow = async () => {
    if (!isWailsRuntime() || !draft.id) return;
    setUploading(true);
    try {
      const snap = await api.backup.upload(draft.id);
      message.success(t('backup.uploaded', { name: snap.name, size: formatBytes(snap.sizeBytes) }));
      const list = await api.backup.listTargets();
      onSaved(list);
      await loadSnapshots(draft.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(t('backup.uploadFail', { error: msg }));
    } finally {
      setUploading(false);
    }
  };

  const handleRestore = (snap: BackupSnapshotInfo) => {
    modal.confirm({
      title: t('backup.restoreTitle'),
      content: t('backup.restoreDesc', { name: snap.name, time: formatSnapshotTime(snap.createdAt) }),
      okText: t('backup.restoreOk'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        setRestoringKey(snap.key);
        try {
          await api.backup.restore(draft.id, snap.key);
          const list = await api.backup.listTargets();
          onSaved(list);
          await onRestored();
          message.success(t('backup.restored'));
          onClose();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          message.error(t('backup.restoreFail', { error: msg }));
        } finally {
          setRestoringKey(null);
        }
      },
    });
  };

  const handleDeleteSnapshot = (snap: BackupSnapshotInfo) => {
    modal.confirm({
      title: t('backup.deleteTitle'),
      content: t('backup.deleteDesc', { name: snap.name }),
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        setDeletingKey(snap.key);
        try {
          await api.backup.deleteSnapshot(draft.id, snap.key);
          message.success(t('backup.deleted'));
          await loadSnapshots(draft.id);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          message.error(t('backup.deleteFail', { error: msg }));
        } finally {
          setDeletingKey(null);
        }
      },
    });
  };

  const configTabContent = (
    <div className="space-y-4 text-xs pt-1">
      {icloudUnavailable && (
        <Alert
          type="warning"
          showIcon
          message={t('backup.icloudMissing')}
          description={t('backup.icloudMissingDesc')}
        />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
            {t('backup.displayName')}
          </div>
          <Input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder={isICloud ? t('backup.namePlaceholderICloud') : t('backup.namePlaceholderS3')}
          />
        </div>
        <div>
          <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
            {t('backup.keepCount')}
          </div>
          <InputNumber
            min={0}
            max={200}
            className="w-full font-mono"
            value={draft.keepCount ?? 10}
            onChange={(v) => setDraft({ ...draft, keepCount: Math.max(0, Number(v) || 0) })}
          />
          <div className="text-[11px] mt-1" style={{ color: token.colorTextTertiary }}>
            {t('backup.keepCountHint')}
          </div>
        </div>
      </div>

      {isICloud ? (
        <div className="space-y-3">
          <div>
            <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
              {t('backup.icloudSubdir')}
            </div>
            <Input
              value={draft.icloudSubdir || ''}
              onChange={(e) => setDraft({ ...draft, icloudSubdir: e.target.value })}
              placeholder="ProxyDeck/backups"
              className="font-mono"
            />
            <div className="text-[11px] mt-1 font-mono truncate" style={{ color: token.colorTextTertiary }}>
              {envInfo?.icloudRoot
                ? `${envInfo.icloudRoot}/${(draft.icloudSubdir || 'ProxyDeck/backups').replace(/^\/+/, '')}`
                : `~/Library/Mobile Documents/com~apple~CloudDocs/${(draft.icloudSubdir || 'ProxyDeck/backups').replace(/^\/+/, '')}`}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3.5">
          <div>
            <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
              {t('backup.quickPreset')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {S3_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      s3Endpoint: preset.endpoint,
                      s3Region: preset.region,
                      s3PathStyle: preset.pathStyle,
                    })
                  }
                  className="px-2 py-1 rounded-[6px] text-[11px] border border-[var(--border-secondary)] bg-[var(--fill-tertiary)] hover:bg-[var(--fill-secondary)] cursor-pointer transition-colors"
                  style={{ color: token.colorText }}
                >
                  {preset.labelKey ? t(preset.labelKey) : preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                {t('backup.endpoint')}
              </div>
              <Input
                value={draft.s3Endpoint || ''}
                onChange={(e) => setDraft({ ...draft, s3Endpoint: e.target.value })}
                placeholder="https://s3.amazonaws.com"
                className="font-mono"
              />
            </div>
            <div>
              <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                Region
              </div>
              <Input
                value={draft.s3Region || ''}
                onChange={(e) => setDraft({ ...draft, s3Region: e.target.value })}
                placeholder="auto / us-east-1"
                className="font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                {t('backup.bucket')}
              </div>
              <Input
                value={draft.s3Bucket || ''}
                onChange={(e) => setDraft({ ...draft, s3Bucket: e.target.value })}
                placeholder="my-proxydeck-backup"
                className="font-mono"
              />
            </div>
            <div>
              <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                {t('backup.prefix')}
              </div>
              <Input
                value={draft.s3Prefix || ''}
                onChange={(e) => setDraft({ ...draft, s3Prefix: e.target.value })}
                placeholder="proxydeck/backups"
                className="font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                Access Key ID
              </div>
              <Input
                value={draft.s3AccessKey || ''}
                onChange={(e) => setDraft({ ...draft, s3AccessKey: e.target.value })}
                placeholder="AKIA..."
                className="font-mono"
              />
            </div>
            <div>
              <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                Secret Access Key
              </div>
              <Input.Password
                value={draft.s3SecretKey || ''}
                onChange={(e) => setDraft({ ...draft, s3SecretKey: e.target.value })}
                placeholder={t('backup.secretPlaceholder')}
                className="font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-[8px] bg-zinc-50/90 dark:bg-white/[0.03]">
            <div>
              <div className="font-medium" style={{ color: token.colorText }}>
                {t('backup.pathStyle')}
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: token.colorTextSecondary }}>
                {t('backup.pathStyleDesc')}
              </div>
            </div>
            <Switch
              checked={Boolean(draft.s3PathStyle)}
              onChange={(v) => setDraft({ ...draft, s3PathStyle: v })}
            />
          </div>
        </div>
      )}

      <div className="border-t border-black/[0.05] dark:border-white/[0.06] pt-3 space-y-2.5">
        <div>
          <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
            {t('backup.encryptionPassword')}
          </div>
          <Input.Password
            value={draft.encryptionPassword || ''}
            onChange={(e) => setDraft({ ...draft, encryptionPassword: e.target.value })}
            placeholder={t('backup.encryptionPasswordPlaceholder')}
            className="font-mono"
          />
          <div className="text-[11px] mt-1" style={{ color: token.colorTextTertiary }}>
            {t('backup.encryptionPasswordHint')}
          </div>
        </div>
      </div>

      <div className="border-t border-black/[0.05] dark:border-white/[0.06] pt-3 space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="font-medium" style={{ color: token.colorText }}>
              {t('backup.autoSyncTitle')}
            </div>
            <div className="text-[11px] mt-0.5" style={{ color: token.colorTextSecondary }}>
              {t('backup.autoSyncDesc')}
            </div>
          </div>
          <Switch
            checked={Boolean(draft.autoSync)}
            onChange={(v) => setDraft({ ...draft, autoSync: v })}
          />
        </div>
      </div>

      {testStatus && (
        <Alert
          type={testStatus.ok ? 'success' : 'error'}
          showIcon
          message={testStatus.ok ? t('backup.connOk') : t('backup.connFail')}
          description={<span className="font-mono text-[11px] break-all">{testStatus.msg}</span>}
        />
      )}
    </div>
  );

  const snapshotsTabContent = (
    <div className="space-y-3 text-xs pt-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div style={{ color: token.colorTextSecondary }}>
          {t('backup.tabHint')}
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="small"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loadingSnapshots ? 'animate-spin' : ''}`} />}
            loading={loadingSnapshots}
            onClick={() => loadSnapshots(draft.id)}
          >
            {t('backup.refreshList')}
          </Button>
          <Button
            type="primary"
            size="small"
            icon={<CloudUpload className="w-3.5 h-3.5" />}
            loading={uploading}
            onClick={handleUploadNow}
          >
            {uploading ? t('backup.uploading') : t('backup.uploadNow')}
          </Button>
        </div>
      </div>

      {snapshots.length === 0 ? (
        <div className="py-8 rounded-[8px] border border-dashed border-[var(--border-secondary)]">
          <Empty
            description={
              loadingSnapshots ? t('backup.loadingSnapshots') : t('backup.emptySnapshots')
            }
          />
        </div>
      ) : (
        <div className="rounded-[8px] border border-[var(--border-secondary)] divide-y divide-[var(--border-secondary)] overflow-hidden max-h-[300px] overflow-y-auto">
          {snapshots.map((snap, idx) => (
            <div
              key={snap.key}
              className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-medium truncate" style={{ color: token.colorText }}>
                    {snap.name}
                  </span>
                  {idx === 0 && (
                    <Tag color="blue" style={{ margin: 0 }}>
                      {t('backup.latest')}
                    </Tag>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] font-mono" style={{ color: token.colorTextTertiary }}>
                  <span>{formatSnapshotTime(snap.createdAt)}</span>
                  <span>·</span>
                  <span>{formatBytes(snap.sizeBytes)}</span>
                  {snap.device && (
                    <>
                      <span>·</span>
                      <span className="truncate">{snap.device}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  size="small"
                  icon={<CloudDownload className="w-3.5 h-3.5" />}
                  loading={restoringKey === snap.key}
                  disabled={Boolean(restoringKey)}
                  onClick={() => handleRestore(snap)}
                >
                  {t('backup.restore')}
                </Button>
                <Button
                  size="small"
                  danger
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  loading={deletingKey === snap.key}
                  disabled={Boolean(deletingKey)}
                  aria-label={t('backup.deleteAria')}
                  onClick={() => handleDeleteSnapshot(snap)}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <Modal
      open={open}
      width={620}
      destroyOnHidden
      onCancel={onClose}
      title={
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-7 h-7 rounded-[7px] inline-flex items-center justify-center shrink-0 ${
              isICloud
                ? 'bg-blue-500/15 text-blue-500'
                : 'bg-amber-500/15 text-amber-500'
            }`}
          >
            {isICloud ? <Cloud className="w-4 h-4" /> : <Server className="w-4 h-4" />}
          </span>
          <span className="truncate">
            {isNew
              ? isICloud
                ? t('backup.addICloudTitle')
                : t('backup.addS3Title')
              : t('backup.configTitle', {
                  name: draft.name === 'S3 兼容存储' ? t('backup.s3DefaultName') : draft.name,
                })}
          </span>
        </div>
      }
      footer={
        <div className="flex items-center justify-between gap-2 w-full">
          <div className="flex items-center gap-2">
            <Button
              icon={<Wifi className="w-3.5 h-3.5" />}
              loading={testing}
              onClick={handleTest}
            >
              {t('backup.testConn')}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="primary" loading={saving} onClick={handleSave}>
              {t('backup.saveConfig')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        {configTabContent}
        {!isNew && draft.configured && (
          <>
            <div className="border-t border-black/[0.06] dark:border-white/[0.08]" />
            <div className="space-y-2.5">
              <div className="text-[13px] font-semibold" style={{ color: token.colorText }}>
                {t('backup.tabRestore')}
              </div>
              {snapshotsTabContent}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};

import React, { useEffect, useState } from 'react';
import { Input, InputNumber, Modal, Switch } from '../components/ui';
import { TargetPickerModal, TargetPickerTrigger } from '../components/TargetPickerModal';
import type { AddSubscriptionRequest, ProxyGraph, ProxyNode, Subscription } from '../types';
import { useI18n } from '../i18n';

interface SubscriptionModalProps {
  open: boolean;
  editing?: Subscription | null;
  proxies: ProxyNode[];
  proxyGraphs: ProxyGraph[];
  subscriptions: Subscription[];
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
  onCancel: () => void;
  onSave: (req: AddSubscriptionRequest) => Promise<void>;
}

export const SubscriptionModal: React.FC<SubscriptionModalProps> = ({
  open,
  editing = null,
  proxies,
  proxyGraphs,
  subscriptions,
  resolveTargetLabel,
  resolveTargetColor,
  onCancel,
  onSave,
}) => {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [intervalHours, setIntervalHours] = useState(12);
  const [proxyId, setProxyId] = useState('DIRECT');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [urlError, setUrlError] = useState('');
  const [saving, setSaving] = useState(false);
  const isEdit = Boolean(editing);

  useEffect(() => {
    if (!open) return;
    setUrlError('');
    setPickerOpen(false);
    if (editing) {
      setName(editing.name);
      setUrl(editing.url);
      setAutoUpdate(Boolean(editing.autoUpdate));
      setIntervalHours(editing.intervalHours || 12);
      setProxyId(editing.proxyId || 'DIRECT');
    } else {
      setName('');
      setUrl('');
      setAutoUpdate(true);
      setIntervalHours(12);
      setProxyId('DIRECT');
    }
  }, [open, editing]);

  const handleOk = async () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setUrlError(t('subModal.errUrl'));
      return;
    }
    setUrlError('');
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        url: trimmedUrl,
        autoUpdate,
        intervalHours: Number(intervalHours) || 12,
        proxyId: proxyId === 'DIRECT' ? '' : proxyId,
      });
    } catch {
      // Error toast is already surfaced by the caller; keep modal open.
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        title={isEdit ? t('subModal.titleEdit') : t('subModal.titleAdd')}
        okText={isEdit ? t('common.save') : t('subModal.fetch')}
        cancelText={t('common.cancel')}
        confirmLoading={saving}
        onCancel={onCancel}
        onOk={handleOk}
        destroyOnHidden
      >
        <div className="space-y-4 mt-1">
          <div>
            <label className="block text-[13px] font-medium mb-1.5">{t('subModal.nameOptional')}</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isEdit ? t('subModal.nameEditPlaceholder') : t('subModal.nameAddPlaceholder')}
            />
          </div>
          <div>
            <label className="block text-[13px] font-medium mb-1.5">
              <span className="text-[var(--destructive)] mr-1">*</span>{t('subModal.url')}
            </label>
            <Input.TextArea
              rows={3}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (urlError) setUrlError('');
              }}
              className="font-mono text-xs"
              placeholder="https://example.com/api/v1/client/subscribe?token=..."
            />
            {urlError && (
              <div className="text-[12px] text-[var(--destructive)] mt-1">{urlError}</div>
            )}
          </div>
          <div>
            <label className="block text-[13px] font-medium mb-1.5">
              {t('subModal.updateProxy')}
              <span className="text-[11px] font-normal opacity-60 ml-1">
                {t('subModal.updateProxyHint')}
              </span>
            </label>
            <TargetPickerTrigger
              label={resolveTargetLabel(proxyId)}
              color={resolveTargetColor(proxyId)}
              tooltip={t('subModal.updateProxyTooltip')}
              onClick={() => setPickerOpen(true)}
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <span className="text-xs opacity-75">{t('subModal.autoUpdate')}</span>
              <Switch size="small" checked={autoUpdate} onChange={setAutoUpdate} />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs opacity-75">{t('subModal.intervalHours')}</span>
              <InputNumber
                min={1}
                max={168}
                size="small"
                className="w-20"
                value={intervalHours}
                onChange={(v) => setIntervalHours(v ?? 12)}
              />
            </div>
          </div>
        </div>
      </Modal>

      <TargetPickerModal
        open={pickerOpen}
        title={t('subModal.pickerTitle')}
        allowReject={false}
        value={proxyId}
        proxies={proxies}
        proxyGraphs={proxyGraphs}
        subscriptions={subscriptions}
        onSelect={(v) => {
          setProxyId(v);
          setPickerOpen(false);
        }}
        onCancel={() => setPickerOpen(false)}
      />
    </>
  );
};

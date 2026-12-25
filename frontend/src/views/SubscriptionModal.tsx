import React, { useEffect, useState } from 'react';
import { Input, InputNumber, Modal, Switch } from '../components/ui';
import type { AddSubscriptionRequest, Subscription } from '../types';

interface SubscriptionModalProps {
  open: boolean;
  editing?: Subscription | null;
  onCancel: () => void;
  onSave: (req: AddSubscriptionRequest) => Promise<void>;
}

export const SubscriptionModal: React.FC<SubscriptionModalProps> = ({
  open,
  editing = null,
  onCancel,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [intervalHours, setIntervalHours] = useState(12);
  const [urlError, setUrlError] = useState('');
  const [saving, setSaving] = useState(false);
  const isEdit = Boolean(editing);

  useEffect(() => {
    if (!open) return;
    setUrlError('');
    if (editing) {
      setName(editing.name);
      setUrl(editing.url);
      setAutoUpdate(Boolean(editing.autoUpdate));
      setIntervalHours(editing.intervalHours || 12);
    } else {
      setName('');
      setUrl('');
      setAutoUpdate(true);
      setIntervalHours(12);
    }
  }, [open, editing]);

  const handleOk = async () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setUrlError('请填写订阅链接');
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
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={isEdit ? '编辑 Clash 订阅' : '导入 Clash 订阅链接'}
      okText={isEdit ? '保存' : '拉取节点列表'}
      cancelText="取消"
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={handleOk}
      destroyOnHidden
    >
      <div className="space-y-4 mt-1">
        <div>
          <label className="block text-[13px] font-medium mb-1.5">订阅名称（选填）</label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={isEdit ? '留空则保留当前名称' : '选填，留空则自动使用订阅返回的名称'}
          />
        </div>
        <div>
          <label className="block text-[13px] font-medium mb-1.5">
            <span className="text-[var(--destructive)] mr-1">*</span>Clash 订阅 URL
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
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="text-xs opacity-75">定时自动拉取更新</span>
            <Switch size="small" checked={autoUpdate} onChange={setAutoUpdate} />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs opacity-75">更新间隔 (小时)</span>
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
  );
};

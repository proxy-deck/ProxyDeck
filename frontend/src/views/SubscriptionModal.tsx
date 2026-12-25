import React, { useEffect, useState } from 'react';
import { Input, InputNumber, Modal, Switch, Tag, Tooltip, useThemeToken } from '../components/ui';
import { Edit3 } from 'lucide-react';
import { TargetPickerModal } from '../components/TargetPickerModal';
import type { AddSubscriptionRequest, ProxyGraph, ProxyNode, Subscription } from '../types';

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
  const { token } = useThemeToken();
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
        proxyId: proxyId === 'DIRECT' ? '' : proxyId,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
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
          <div>
            <label className="block text-[13px] font-medium mb-1.5">
              更新代理
              <span className="text-[11px] font-normal opacity-60 ml-1">
                （默认直连，订阅被墙或超时时可指定代理）
              </span>
            </label>
            <Tooltip title="点击选择订阅更新代理">
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="w-full min-w-0 rounded border px-3 flex items-center justify-between gap-2 text-xs cursor-pointer hover:opacity-85 transition-opacity"
                style={{
                  borderColor: token.colorBorder,
                  backgroundColor: token.colorBgContainer,
                  color: token.colorText,
                  height: 36,
                }}
              >
                <Tag
                  color={resolveTargetColor(proxyId)}
                  style={{
                    margin: 0,
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {resolveTargetLabel(proxyId)}
                </Tag>
                <span className="inline-flex items-center gap-1 text-[11px] opacity-60 shrink-0">
                  <Edit3 className="w-3 h-3" />
                  点击选择
                </span>
              </button>
            </Tooltip>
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

      <TargetPickerModal
        open={pickerOpen}
        title="选择订阅更新代理"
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

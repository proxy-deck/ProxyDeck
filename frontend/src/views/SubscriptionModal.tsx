import React, { useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Switch } from 'antd';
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
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const isEdit = Boolean(editing);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (editing) {
      form.setFieldsValue({
        name: editing.name,
        url: editing.url,
        autoUpdate: editing.autoUpdate,
        intervalHours: editing.intervalHours || 12,
      });
    } else {
      form.setFieldsValue({ autoUpdate: true, intervalHours: 12 });
    }
  }, [open, editing, form]);

  const handleOk = async () => {
    const vals = await form.validateFields();
    setSaving(true);
    try {
      await onSave({
        name: String(vals.name ?? '').trim(),
        url: vals.url.trim(),
        autoUpdate: Boolean(vals.autoUpdate),
        intervalHours: Number(vals.intervalHours) || 12,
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
      <Form form={form} layout="vertical" className="mt-3">
        <Form.Item label="订阅名称（选填）" name="name">
          <Input
            placeholder={
              isEdit ? '留空则保留当前名称' : '选填，留空则自动使用订阅返回的名称'
            }
          />
        </Form.Item>
        <Form.Item
          label="Clash 订阅 URL"
          name="url"
          rules={[{ required: true, message: '请填写订阅链接' }]}
        >
          <Input.TextArea
            rows={3}
            className="font-mono text-xs"
            placeholder="https://example.com/api/v1/client/subscribe?token=..."
          />
        </Form.Item>
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="text-xs opacity-75">定时自动拉取更新</span>
            <Form.Item name="autoUpdate" valuePropName="checked" noStyle>
              <Switch size="small" />
            </Form.Item>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs opacity-75">更新间隔 (小时)</span>
            <Form.Item name="intervalHours" noStyle>
              <InputNumber min={1} max={168} size="small" className="w-20" />
            </Form.Item>
          </div>
        </div>
      </Form>
    </Modal>
  );
};

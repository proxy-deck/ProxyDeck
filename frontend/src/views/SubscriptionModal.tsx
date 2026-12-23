import React, { useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Switch } from 'antd';
import type { AddSubscriptionRequest } from '../types';

interface SubscriptionModalProps {
  open: boolean;
  onCancel: () => void;
  onAdd: (req: AddSubscriptionRequest) => Promise<void>;
}

export const SubscriptionModal: React.FC<SubscriptionModalProps> = ({ open, onCancel, onAdd }) => {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      form.resetFields();
      form.setFieldsValue({ autoUpdate: true, intervalHours: 12 });
    }
  }, [open, form]);

  const handleOk = async () => {
    const vals = await form.validateFields();
    setSaving(true);
    try {
      await onAdd({
        name: vals.name.trim(),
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
      title="导入 Clash 订阅链接"
      okText="拉取节点列表"
      cancelText="取消"
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={handleOk}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" className="mt-3">
        <Form.Item label="订阅名称" name="name" rules={[{ required: true, message: '请填写订阅名称' }]}>
          <Input placeholder="例如：北美低延迟订阅" />
        </Form.Item>
        <Form.Item label="Clash 订阅 URL" name="url" rules={[{ required: true, message: '请填写订阅链接' }]}>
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

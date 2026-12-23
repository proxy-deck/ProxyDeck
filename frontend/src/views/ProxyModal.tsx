import React, { useEffect, useState } from 'react';
import { Form, Input, InputNumber, Modal, Select, Switch } from 'antd';
import type { ProxyNode } from '../types';

interface ProxyModalProps {
  open: boolean;
  editing: ProxyNode | null;
  onCancel: () => void;
  onSave: (node: ProxyNode) => Promise<void>;
}

export const ProxyModal: React.FC<ProxyModalProps> = ({ open, editing, onCancel, onSave }) => {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const protocol = Form.useWatch('protocol', form) || 'SOCKS5';

  useEffect(() => {
    if (open) {
      if (editing) {
        form.setFieldsValue({
          name: editing.name,
          protocol: editing.protocol,
          host: editing.host,
          port: editing.port,
          username: editing.username || '',
          password: editing.password || '',
          authType: editing.authType || 'Password',
          privateKeyPath: editing.privateKeyPath || '',
          udp: editing.udp,
          remark: editing.remark || '',
          cipher: editing.extra?.cipher || 'aes-256-gcm',
          uuid: editing.extra?.uuid || '',
          sni: editing.extra?.sni || '',
          tls: editing.extra?.tls || false,
          skipCertVerify: editing.extra?.skipCertVerify || false,
        });
      } else {
        form.resetFields();
        form.setFieldsValue({
          protocol: 'SOCKS5',
          port: 1080,
          authType: 'Password',
          udp: true,
          cipher: 'aes-256-gcm',
        });
      }
    }
  }, [open, editing, form]);

  const handleOk = async () => {
    const vals = await form.validateFields();
    setSaving(true);
    try {
      const node: ProxyNode = {
        id: editing?.id || '',
        name: vals.name.trim(),
        protocol: vals.protocol,
        host: vals.host.trim(),
        port: Number(vals.port) || 1080,
        username: vals.username?.trim() || '',
        password: vals.password || '',
        authType: vals.authType || 'Password',
        privateKeyPath: vals.privateKeyPath?.trim() || '',
        udp: Boolean(vals.udp),
        source: editing?.source || '手动添加',
        subscriptionId: editing?.subscriptionId,
        latency: editing?.latency || 0,
        status: editing?.status || 'unknown',
        remark: vals.remark?.trim() || '',
        extra: {
          ...editing?.extra,
          cipher: vals.cipher,
          uuid: vals.uuid,
          sni: vals.sni,
          tls: vals.protocol === 'Trojan' || vals.protocol === 'HTTPS' ? true : Boolean(vals.tls),
          skipCertVerify: Boolean(vals.skipCertVerify),
        },
      };
      await onSave(node);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editing ? '编辑代理节点' : '手动添加代理节点'}
      okText="保存节点"
      cancelText="取消"
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={handleOk}
      destroyOnHidden
      width={540}
    >
      <Form form={form} layout="vertical" size="middle" className="mt-3">
        <div className="grid grid-cols-3 gap-3">
          <Form.Item
            label="节点名称"
            name="name"
            className="col-span-2 mb-3"
            rules={[{ required: true, message: '请填写节点名称' }]}
          >
            <Input placeholder="例如：代理 D · 首尔高速" />
          </Form.Item>
          <Form.Item label="协议类型" name="protocol" className="mb-3" rules={[{ required: true }]}>
            <Select
              onChange={(proto) => {
                const defaultPort = proto === 'SSH' ? 22 : proto === 'HTTP' ? 8080 : proto === 'Trojan' || proto === 'HTTPS' ? 443 : 1080;
                form.setFieldValue('port', defaultPort);
              }}
              options={[
                { value: 'SOCKS5', label: 'SOCKS5' },
                { value: 'HTTP', label: 'HTTP' },
                { value: 'HTTPS', label: 'HTTPS' },
                { value: 'SSH', label: 'SSH' },
                { value: 'Trojan', label: 'Trojan' },
                { value: 'VMess', label: 'VMess' },
                { value: 'SS', label: 'SS' },
              ]}
            />
          </Form.Item>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <Form.Item
            label="服务器地址"
            name="host"
            className="col-span-2 mb-3"
            rules={[{ required: true, message: '请填写服务器地址' }]}
          >
            <Input placeholder="1.2.3.4 或 proxy.example.com" className="font-mono" />
          </Form.Item>
          <Form.Item label="端口" name="port" className="mb-3" rules={[{ required: true }]}>
            <InputNumber min={1} max={65535} className="w-full font-mono" />
          </Form.Item>
        </div>

        {protocol === 'VMess' ? (
          <div className="grid grid-cols-2 gap-3">
            <Form.Item label="UUID" name="uuid" className="mb-3" rules={[{ required: true, message: '请填写 UUID' }]}>
              <Input className="font-mono" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
            </Form.Item>
            <Form.Item label="SNI (TLS)" name="sni" className="mb-3">
              <Input className="font-mono" placeholder="可选" />
            </Form.Item>
          </div>
        ) : protocol === 'SS' ? (
          <div className="grid grid-cols-2 gap-3">
            <Form.Item label="加密方式" name="cipher" className="mb-3">
              <Select
                options={[
                  { value: 'aes-256-gcm', label: 'aes-256-gcm' },
                  { value: 'aes-128-gcm', label: 'aes-128-gcm' },
                  { value: 'chacha20-ietf-poly1305', label: 'chacha20-ietf-poly1305' },
                  { value: '2022-blake3-aes-128-gcm', label: '2022-blake3-aes-128-gcm' },
                  { value: '2022-blake3-aes-256-gcm', label: '2022-blake3-aes-256-gcm' },
                ]}
              />
            </Form.Item>
            <Form.Item label="密码" name="password" className="mb-3" rules={[{ required: true }]}>
              <Input.Password />
            </Form.Item>
          </div>
        ) : protocol === 'Trojan' ? (
          <div className="grid grid-cols-2 gap-3">
            <Form.Item label="密码" name="password" className="mb-3" rules={[{ required: true }]}>
              <Input.Password />
            </Form.Item>
            <Form.Item label="SNI" name="sni" className="mb-3">
              <Input className="font-mono" placeholder="可选" />
            </Form.Item>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Form.Item label="用户名（可选）" name="username" className="mb-3">
              <Input />
            </Form.Item>
            {protocol === 'SSH' ? (
              <Form.Item label="认证方式" name="authType" className="mb-3">
                <Select
                  options={[
                    { value: 'PrivateKey', label: 'SSH 私钥 (~/.ssh/id_ed25519)' },
                    { value: 'Password', label: '密码认证' },
                  ]}
                />
              </Form.Item>
            ) : (
              <Form.Item label="密码（可选）" name="password" className="mb-3">
                <Input.Password />
              </Form.Item>
            )}
          </div>
        )}

        {protocol === 'SSH' && (
          <div className="grid grid-cols-2 gap-3">
            <Form.Item label="私钥路径" name="privateKeyPath" className="mb-3">
              <Input className="font-mono" placeholder="~/.ssh/id_ed25519" />
            </Form.Item>
            <Form.Item label="密码 / 私钥口令" name="password" className="mb-3">
              <Input.Password />
            </Form.Item>
          </div>
        )}

        {(protocol === 'Trojan' || protocol === 'VMess' || protocol === 'HTTPS') && (
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs opacity-75">跳过 TLS 证书校验（skip-cert-verify）</span>
            <Form.Item name="skipCertVerify" valuePropName="checked" noStyle>
              <Switch size="small" />
            </Form.Item>
          </div>
        )}

        <div className="flex items-center justify-between mb-3">
          <span className="text-xs opacity-75">启用 UDP 转发（适用于 SOCKS5 / QUIC / Trojan / SS）</span>
          <Form.Item name="udp" valuePropName="checked" noStyle>
            <Switch size="small" />
          </Form.Item>
        </div>

        <Form.Item label="备注" name="remark" className="mb-0">
          <Input placeholder="用途说明" />
        </Form.Item>
      </Form>
    </Modal>
  );
};

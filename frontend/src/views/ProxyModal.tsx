import React, { useEffect, useState } from 'react';
import { Input, InputNumber, Modal, Select, Switch } from '../components/ui';
import { api } from '../api/client';
import type { ProxyNode } from '../types';

interface ProxyModalProps {
  open: boolean;
  editing: ProxyNode | null;
  onCancel: () => void;
  onSave: (node: ProxyNode) => Promise<void>;
}

export const ProxyModal: React.FC<ProxyModalProps> = ({ open, editing, onCancel, onSave }) => {
  const [name, setName] = useState('');
  const [protocol, setProtocol] = useState('SOCKS5');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(1080);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authType, setAuthType] = useState('Password');
  const [privateKeyPath, setPrivateKeyPath] = useState('');
  const [timeoutSec, setTimeoutSec] = useState(30);
  const [udp, setUdp] = useState(true);
  const [remark, setRemark] = useState('');
  const [cipher, setCipher] = useState('aes-256-gcm');
  const [uuid, setUuid] = useState('');
  const [sni, setSni] = useState('');
  const [tls, setTls] = useState(false);
  const [skipCertVerify, setSkipCertVerify] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [sshKeys, setSshKeys] = useState<string[]>([]);

  useEffect(() => {
    if (!open || protocol !== 'SSH') return;
    let cancelled = false;
    api.proxy
      .listSSHKeys()
      .then((keys) => {
        if (cancelled) return;
        setSshKeys(keys);
        setPrivateKeyPath((prev) => (!prev.trim() && keys.length > 0 && authType === 'PrivateKey' ? keys[0] : prev));
      })
      .catch(() => {
        if (!cancelled) setSshKeys([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, protocol, authType]);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (editing) {
      setName(editing.name);
      setProtocol(editing.protocol);
      setHost(editing.host);
      setPort(editing.port);
      setUsername(editing.username || '');
      setPassword(editing.password || '');
      setAuthType(editing.authType || 'Password');
      setPrivateKeyPath(editing.privateKeyPath || '');
      setTimeoutSec(editing.extra?.timeoutSec && editing.extra.timeoutSec > 0 ? editing.extra.timeoutSec : 30);
      setUdp(editing.udp);
      setRemark(editing.remark || '');
      setCipher(editing.extra?.cipher || 'aes-256-gcm');
      setUuid(editing.extra?.uuid || '');
      setSni(editing.extra?.sni || '');
      setTls(Boolean(editing.extra?.tls));
      setSkipCertVerify(Boolean(editing.extra?.skipCertVerify));
    } else {
      setName('');
      setProtocol('SOCKS5');
      setHost('');
      setPort(1080);
      setUsername('');
      setPassword('');
      setAuthType('Password');
      setPrivateKeyPath('');
      setTimeoutSec(30);
      setUdp(true);
      setRemark('');
      setCipher('aes-256-gcm');
      setUuid('');
      setSni('');
      setTls(false);
      setSkipCertVerify(false);
    }
  }, [open, editing]);

  const handleOk = async () => {
    const nextErr: Record<string, string> = {};
    if (!name.trim()) nextErr.name = '请填写节点名称';
    if (!host.trim()) nextErr.host = '请填写服务器地址';
    if (protocol === 'VMess' && !uuid.trim()) nextErr.uuid = '请填写 UUID';
    if ((protocol === 'SS' || protocol === 'Trojan') && !password) nextErr.password = '请填写密码';
    if (Object.keys(nextErr).length > 0) {
      setErrors(nextErr);
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      const node: ProxyNode = {
        id: editing?.id || '',
        name: name.trim(),
        protocol: protocol as ProxyNode['protocol'],
        host: host.trim(),
        port: Number(port) || 1080,
        username: username.trim(),
        password,
        authType: authType as ProxyNode['authType'],
        privateKeyPath: privateKeyPath.trim(),
        udp,
        source: editing?.source || '手动添加',
        subscriptionId: editing?.subscriptionId,
        latency: editing?.latency || 0,
        status: editing?.status || 'unknown',
        remark: remark.trim(),
        extra: {
          ...editing?.extra,
          cipher,
          uuid,
          sni,
          tls: protocol === 'Trojan' || protocol === 'HTTPS' ? true : tls,
          skipCertVerify,
          ...(protocol === 'SSH' ? { timeoutSec: Math.max(1, Math.floor(Number(timeoutSec) || 30)) } : {}),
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
      <div className="space-y-3 mt-1">
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <label className="block text-[13px] font-medium mb-1">
              <span className="text-[var(--destructive)] mr-1">*</span>节点名称
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：代理 D · 首尔高速"
            />
            {errors.name && <div className="text-[12px] text-[var(--destructive)] mt-1">{errors.name}</div>}
          </div>
          <div>
            <label className="block text-[13px] font-medium mb-1">协议类型</label>
            <Select
              className="w-full"
              value={protocol}
              onChange={(proto) => {
                setProtocol(proto);
                const defaultPort = proto === 'SSH' ? 22 : proto === 'HTTP' ? 8080 : proto === 'Trojan' || proto === 'HTTPS' ? 443 : 1080;
                setPort(defaultPort);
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
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <label className="block text-[13px] font-medium mb-1">
              <span className="text-[var(--destructive)] mr-1">*</span>服务器地址
            </label>
            <Input
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="1.2.3.4 或 proxy.example.com"
              className="font-mono"
            />
            {errors.host && <div className="text-[12px] text-[var(--destructive)] mt-1">{errors.host}</div>}
          </div>
          <div>
            <label className="block text-[13px] font-medium mb-1">端口</label>
            <InputNumber
              min={1}
              max={65535}
              value={port}
              onChange={(v) => setPort(v ?? 1080)}
              className="w-full font-mono"
            />
          </div>
        </div>

        {protocol === 'VMess' ? (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium mb-1">
                <span className="text-[var(--destructive)] mr-1">*</span>UUID
              </label>
              <Input
                value={uuid}
                onChange={(e) => setUuid(e.target.value)}
                className="font-mono"
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              />
              {errors.uuid && <div className="text-[12px] text-[var(--destructive)] mt-1">{errors.uuid}</div>}
            </div>
            <div>
              <label className="block text-[13px] font-medium mb-1">SNI (TLS)</label>
              <Input value={sni} onChange={(e) => setSni(e.target.value)} className="font-mono" placeholder="可选" />
            </div>
          </div>
        ) : protocol === 'SS' ? (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium mb-1">加密方式</label>
              <Select
                className="w-full"
                value={cipher}
                onChange={setCipher}
                options={[
                  { value: 'aes-256-gcm', label: 'aes-256-gcm' },
                  { value: 'aes-128-gcm', label: 'aes-128-gcm' },
                  { value: 'chacha20-ietf-poly1305', label: 'chacha20-ietf-poly1305' },
                  { value: '2022-blake3-aes-128-gcm', label: '2022-blake3-aes-128-gcm' },
                  { value: '2022-blake3-aes-256-gcm', label: '2022-blake3-aes-256-gcm' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium mb-1">
                <span className="text-[var(--destructive)] mr-1">*</span>密码
              </label>
              <Input.Password value={password} onChange={(e) => setPassword(e.target.value)} />
              {errors.password && <div className="text-[12px] text-[var(--destructive)] mt-1">{errors.password}</div>}
            </div>
          </div>
        ) : protocol === 'Trojan' ? (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium mb-1">
                <span className="text-[var(--destructive)] mr-1">*</span>密码
              </label>
              <Input.Password value={password} onChange={(e) => setPassword(e.target.value)} />
              {errors.password && <div className="text-[12px] text-[var(--destructive)] mt-1">{errors.password}</div>}
            </div>
            <div>
              <label className="block text-[13px] font-medium mb-1">SNI</label>
              <Input value={sni} onChange={(e) => setSni(e.target.value)} className="font-mono" placeholder="可选" />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium mb-1">用户名（可选）</label>
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            </div>
            {protocol === 'SSH' ? (
              <div>
                <label className="block text-[13px] font-medium mb-1">认证方式</label>
                <Select
                  className="w-full"
                  value={authType}
                  onChange={setAuthType}
                  options={[
                    { value: 'PrivateKey', label: 'SSH 私钥' },
                    { value: 'Password', label: '密码认证' },
                  ]}
                />
              </div>
            ) : (
              <div>
                <label className="block text-[13px] font-medium mb-1">密码（可选）</label>
                <Input.Password value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
            )}
          </div>
        )}

        {protocol === 'SSH' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[13px] font-medium mb-1">私钥路径</label>
                <Input
                  list="ssh-key-options"
                  value={privateKeyPath}
                  onChange={(e) => setPrivateKeyPath(e.target.value)}
                  className="font-mono"
                  placeholder={sshKeys[0] || '未检测到 ~/.ssh 私钥，可输入绝对路径'}
                />
                {sshKeys.length > 0 && (
                  <datalist id="ssh-key-options">
                    {sshKeys.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                )}
              </div>
              <div>
                <label className="block text-[13px] font-medium mb-1">密码 / 私钥口令</label>
                <Input.Password value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[13px] font-medium mb-1">超时时间（秒）</label>
                <InputNumber
                  min={1}
                  max={300}
                  value={timeoutSec}
                  onChange={(v) => setTimeoutSec(v ?? 30)}
                  className="w-full font-mono"
                  placeholder="30"
                />
              </div>
            </div>
          </>
        )}

        {(protocol === 'Trojan' || protocol === 'VMess' || protocol === 'HTTPS') && (
          <div className="flex items-center justify-between">
            <span className="text-xs opacity-75">跳过 TLS 证书校验（skip-cert-verify）</span>
            <Switch size="small" checked={skipCertVerify} onChange={setSkipCertVerify} />
          </div>
        )}

        <div className="flex items-center justify-between">
          <span className="text-xs opacity-75">启用 UDP 转发（适用于 SOCKS5 / QUIC / Trojan / SS）</span>
          <Switch size="small" checked={udp} onChange={setUdp} />
        </div>

        <div>
          <label className="block text-[13px] font-medium mb-1">备注</label>
          <Input value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="用途说明" />
        </div>
      </div>
    </Modal>
  );
};

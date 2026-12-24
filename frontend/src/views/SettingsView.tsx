import React, { useEffect, useState } from 'react';
import { Button, Card, Divider, Input, InputNumber, Segmented, Select, Switch, Tag, theme } from 'antd';
import { Check, Cpu, Database, Globe, Radio, Sliders, Sparkles } from 'lucide-react';
import type { AppSettings, DNSConfig, ProxyGroup, ProxyNode, RuntimeInfo } from '../types';
import { PRIMARY_COLORS } from '../utils/format';

interface SettingsViewProps {
  settings: AppSettings;
  dnsConfig: DNSConfig;
  runtimeInfo: RuntimeInfo;
  proxies: ProxyNode[];
  proxyGroups: ProxyGroup[];
  resolveTargetLabel: (id: string) => string;
  onSaveSettings: (s: AppSettings) => Promise<void>;
  onSaveDns: (d: DNSConfig) => Promise<void>;
  onAddDoh: (name: string, url: string) => Promise<void>;
  onInstallHelper: () => Promise<void>;
  onUninstallHelper: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  dnsConfig,
  runtimeInfo,
  proxies,
  proxyGroups,
  resolveTargetLabel,
  onSaveSettings,
  onSaveDns,
  onAddDoh,
  onInstallHelper,
  onUninstallHelper,
}) => {
  const { token } = theme.useToken();
  const [dnsDraft, setDnsDraft] = useState<DNSConfig>(dnsConfig);
  const [settingsDraft, setSettingsDraft] = useState<AppSettings>(settings);
  const [newDohUrl, setNewDohUrl] = useState('');
  const [newTestUrl, setNewTestUrl] = useState('');

  useEffect(() => {
    setDnsDraft(dnsConfig);
  }, [dnsConfig]);

  useEffect(() => {
    setSettingsDraft(settings);
  }, [settings]);

  const patchSettings = async (partial: Partial<AppSettings>) => {
    const next = { ...settingsDraft, ...partial };
    setSettingsDraft(next);
    await onSaveSettings(next);
  };

  return (
    <div className="space-y-4 w-full max-w-4xl mx-auto pb-6">
      <div>
        <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
          应用设置
        </h1>
        <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
          配置主题外观、强调色、开机自启动以及 TUN + gVisor 桌面端运行行为（当前环境：{runtimeInfo.os} ·{' '}
          {runtimeInfo.isElevated ? '管理员权限' : '普通用户 / 管理模式'}）
        </p>
      </div>

      {/* Appearance */}
      <Card
        title={
          <span className="flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            外观与主题
          </span>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">主题模式</div>
              <div className="opacity-60 mt-0.5">切换浅色、深色或跟随操作系统外观</div>
            </div>
            <Segmented
              value={settingsDraft.themeMode}
              onChange={(v) => patchSettings({ themeMode: String(v) })}
              options={[
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' },
                { value: 'system', label: '跟随系统' },
              ]}
            />
          </div>

          <Divider style={{ margin: '12px 0' }} />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">主题强调色</div>
              <div className="opacity-60 mt-0.5">应用于导航高亮条、品牌图标及主要交互焦点</div>
            </div>
            <div className="flex items-center gap-2.5">
              {PRIMARY_COLORS.map((c) => {
                const selected = settingsDraft.primaryColor === c.hex;
                return (
                  <button
                    key={c.hex}
                    type="button"
                    title={c.name}
                    onClick={() => patchSettings({ primaryColor: c.hex })}
                    style={{ backgroundColor: c.hex }}
                    className={`w-6 h-6 rounded-full inline-flex items-center justify-center transition-transform cursor-pointer ${
                      selected ? 'ring-2 ring-offset-2 ring-black/30 scale-110' : 'hover:scale-105'
                    }`}
                  >
                    {selected && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                  </button>
                );
              })}
            </div>
          </div>

          <Divider style={{ margin: '12px 0' }} />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">窗口按钮风格</div>
              <div className="opacity-60 mt-0.5">切换标题栏无边框窗口控制按钮的位置</div>
            </div>
            <Segmented
              value={settingsDraft.windowPlatform}
              onChange={(v) => patchSettings({ windowPlatform: String(v) })}
              options={[
                { value: 'auto', label: '自动' },
                { value: 'mac', label: 'macOS（左侧）' },
                { value: 'win', label: 'Windows（右侧）' },
              ]}
            />
          </div>
        </div>
      </Card>

      {/* Startup & Window */}
      <Card
        title={
          <span className="flex items-center gap-2">
            <Sliders className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            常规与自启动
          </span>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium flex items-center gap-2">
                <span>特权后台守护服务（Helper）</span>
                {runtimeInfo.helperRunning ? (
                  runtimeInfo.helperOutdated ? (
                    <Tag color="orange" style={{ margin: 0 }}>版本过旧，需更新</Tag>
                  ) : (
                    <Tag color="green" style={{ margin: 0 }}>运行中（免密模式）</Tag>
                  )
                ) : runtimeInfo.helperInstalled ? (
                  <Tag color="orange" style={{ margin: 0 }}>已安装未运行</Tag>
                ) : (
                  <Tag style={{ margin: 0 }}>未安装</Tag>
                )}
              </div>
              <div className="opacity-60 mt-0.5">
                {runtimeInfo.helperRunning && runtimeInfo.helperOutdated
                  ? '当前运行的后台服务版本与程序不一致，请点击右侧「重新安装 / 更新」应用最新修复（会短暂重启 TUN）'
                  : '主程序以普通权限运行；安装一次守护服务后，系统开机自启与开关 TUN 均不再需要输入密码'}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {runtimeInfo.helperInstalled || runtimeInfo.helperRunning ? (
                <Button danger size="small" onClick={onUninstallHelper}>
                  卸载服务
                </Button>
              ) : null}
              <Button type="primary" size="small" onClick={onInstallHelper}>
                {runtimeInfo.helperInstalled ? '重新安装 / 更新' : '安装后台服务'}
              </Button>
            </div>
          </div>
          <Divider style={{ margin: '8px 0' }} />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">开机自动启动</div>
              <div className="opacity-60 mt-0.5">系统登录后自动拉起 ProxyDeck 客户端</div>
            </div>
            <Switch checked={settingsDraft.autoStart} onChange={(v) => patchSettings({ autoStart: v })} />
          </div>
          <Divider style={{ margin: '8px 0' }} />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">启动时自动接管流量（TUN）</div>
              <div className="opacity-60 mt-0.5">程序启动且具备管理员权限时自动开启 TUN + gVisor 协议栈</div>
            </div>
            <Switch checked={settingsDraft.autoStartTun} onChange={(v) => patchSettings({ autoStartTun: v })} />
          </div>
          <Divider style={{ margin: '8px 0' }} />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">启动时最小化到托盘</div>
              <div className="opacity-60 mt-0.5">开机自启动后不弹出主窗口，静默驻留后台</div>
            </div>
            <Switch checked={settingsDraft.startMinimized} onChange={(v) => patchSettings({ startMinimized: v })} />
          </div>
          <Divider style={{ margin: '8px 0' }} />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">点击关闭按钮时</div>
              <div className="opacity-60 mt-0.5">控制无边框窗口关闭按钮的默认行为</div>
            </div>
            <Select
              className="w-64"
              value={settingsDraft.closeAction}
              onChange={(v) => patchSettings({ closeAction: v })}
              options={[
                { value: 'tray', label: '最小化到系统托盘（保持代理）' },
                { value: 'quit', label: '完全退出程序并卸载 TUN' },
              ]}
            />
          </div>
        </div>
      </Card>

      {/* DNS Engine Config */}
      <Card
        title={
          <span className="flex items-center gap-2">
            <Globe className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            DNS 引擎配置
          </span>
        }
      >
        <div className="space-y-4 text-xs">
          <div className="flex items-center gap-2 font-medium">
            <Radio className="w-3.5 h-3.5" style={{ color: token.colorPrimary }} />
            <span>DNS via Proxy（Fake-IP）参数</span>
            {dnsDraft.mode === 'fake-ip' && <Tag color="blue" style={{ margin: 0 }}>当前生效</Tag>}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="mb-1.5 opacity-75">Fake-IP 保留网段 (CIDR)</div>
              <Input
                value={dnsDraft.fakeIpCidr}
                onChange={(e) => setDnsDraft({ ...dnsDraft, fakeIpCidr: e.target.value })}
                className="font-mono"
              />
            </div>
            <div>
              <div className="mb-1.5 opacity-75">映射池最大容量</div>
              <InputNumber
                min={256}
                max={65535}
                className="w-full font-mono"
                value={dnsDraft.fakeIpPoolSize}
                onChange={(v) => setDnsDraft({ ...dnsDraft, fakeIpPoolSize: Number(v) || 65535 })}
              />
            </div>
          </div>

          <Divider style={{ margin: '12px 0' }} />

          <div className="flex items-center gap-2 font-medium">
            <Database className="w-3.5 h-3.5 text-[#52c41a]" />
            <span>本地 DoH + 智能缓存参数</span>
            {dnsDraft.mode === 'local-doh' && <Tag color="green" style={{ margin: 0 }}>当前生效</Tag>}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="mb-1.5 opacity-75">DoH 查询出口代理</div>
              <Select
                className="w-full"
                value={dnsDraft.dohProxyId}
                onChange={(v) => setDnsDraft({ ...dnsDraft, dohProxyId: v })}
                options={[
                  { value: 'DIRECT', label: 'DIRECT · 直连（不走代理）' },
                  ...(proxyGroups.length > 0
                    ? [
                        {
                          label: '代理组',
                          options: proxyGroups.map((g) => ({ value: g.id, label: `${g.name} (${g.mode === 'chain' ? 'Chain' : 'LB'})` })),
                        },
                      ]
                    : []),
                  ...(proxies.length > 0
                    ? [
                        {
                          label: '代理节点',
                          options: proxies.map((p) => ({ value: p.id, label: `${p.name} (${p.protocol})` })),
                        },
                      ]
                    : []),
                ]}
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <div className="mb-1.5 opacity-75">默认 TTL (s)</div>
                <InputNumber
                  min={1}
                  className="w-full font-mono"
                  value={dnsDraft.cacheDefaultTtl}
                  onChange={(v) => setDnsDraft({ ...dnsDraft, cacheDefaultTtl: Number(v) || 300 })}
                />
              </div>
              <div>
                <div className="mb-1.5 opacity-75">最小 TTL (s)</div>
                <InputNumber
                  min={1}
                  className="w-full font-mono"
                  value={dnsDraft.cacheMinTtl}
                  onChange={(v) => setDnsDraft({ ...dnsDraft, cacheMinTtl: Number(v) || 60 })}
                />
              </div>
              <div>
                <div className="mb-1.5 opacity-75">最大 TTL (s)</div>
                <InputNumber
                  min={1}
                  className="w-full font-mono"
                  value={dnsDraft.cacheMaxTtl}
                  onChange={(v) => setDnsDraft({ ...dnsDraft, cacheMaxTtl: Number(v) || 3600 })}
                />
              </div>
            </div>
            <div>
              <div className="mb-1.5 opacity-75">DoH 上游服务器（单选）</div>
              <Select
                className="w-full font-mono"
                value={dnsDraft.selectedDohId}
                onChange={(v) => setDnsDraft({ ...dnsDraft, selectedDohId: v })}
                options={dnsDraft.dohServers.map((s) => ({ value: s.id, label: `${s.name} — ${s.url}` }))}
              />
            </div>
            <div>
              <div className="mb-1.5 opacity-75">添加自定义 DoH 地址</div>
              <div className="flex gap-2">
                <Input
                  value={newDohUrl}
                  onChange={(e) => setNewDohUrl(e.target.value)}
                  placeholder="https://example.com/dns-query"
                  className="font-mono"
                />
                <Button
                  onClick={async () => {
                    if (!newDohUrl.trim()) return;
                    await onAddDoh('自定义 DoH', newDohUrl.trim());
                    setNewDohUrl('');
                  }}
                >
                  添加并选中
                </Button>
              </div>
            </div>
            <div className="md:col-span-2 px-3 py-2 rounded-[6px] bg-[#52c41a]/12 border border-[#52c41a]/40 text-xs text-[#389e0d]">
              当前 DoH 请求将经由 <strong>{resolveTargetLabel(dnsDraft.dohProxyId)}</strong> 转发，查询结果在本地缓存{' '}
              {dnsDraft.cacheMinTtl}s ~ {dnsDraft.cacheMaxTtl}s。
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <Button type="primary" onClick={() => onSaveDns(dnsDraft)}>
              保存 DNS 配置
            </Button>
          </div>
        </div>
      </Card>

      {/* Kernel & Logs */}
      <Card
        title={
          <span className="flex items-center gap-2">
            <Cpu className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            内核与日志参数
          </span>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div>
            <div className="mb-1.5 opacity-75">
              TUN 虚拟网卡名 <span className="opacity-60">（macOS 填 utun 或留空自动分配）</span>
            </div>
            <Input
              value={settingsDraft.tunName}
              onChange={(e) => setSettingsDraft({ ...settingsDraft, tunName: e.target.value })}
              placeholder="utun"
              className="font-mono"
            />
          </div>
          <div>
            <div className="mb-1.5 opacity-75">MTU 大小</div>
            <Select
              className="w-full font-mono"
              value={settingsDraft.tunMtu}
              onChange={(v) => setSettingsDraft({ ...settingsDraft, tunMtu: v })}
              options={[
                { value: 9000, label: '9000（推荐）' },
                { value: 1500, label: '1500（标准以太网）' },
                { value: 1400, label: '1400（兼容性优先）' },
              ]}
            />
          </div>
          <div>
            <div className="mb-1.5 opacity-75">连接 / DNS 日志上限（SQLite）</div>
            <Select
              className="w-full font-mono"
              value={settingsDraft.logRetention}
              onChange={(v) => setSettingsDraft({ ...settingsDraft, logRetention: v })}
              options={[
                { value: 1000, label: '1000 条' },
                { value: 5000, label: '5000 条' },
                { value: 10000, label: '10000 条（上限）' },
              ]}
            />
          </div>
          <div>
            <div className="mb-1.5 opacity-75">测速超时时间（秒）</div>
            <InputNumber
              min={1}
              max={60}
              className="w-full font-mono"
              value={settingsDraft.latencyTestTimeoutSec || 5}
              onChange={(v) =>
                setSettingsDraft({
                  ...settingsDraft,
                  latencyTestTimeoutSec: Math.max(1, Math.min(60, Math.round(Number(v) || 5))),
                })
              }
            />
          </div>
          <div className="sm:col-span-2">
            <div className="mb-1.5 opacity-75">
              测速 / 健康检测 URL 列表 <span className="opacity-60">（新建代理组时可从中下拉选择）</span>
            </div>
            <div className="space-y-2">
              <div className="flex gap-2">
                <Input
                  value={newTestUrl}
                  onChange={(e) => setNewTestUrl(e.target.value)}
                  onPressEnter={() => {
                    const url = newTestUrl.trim();
                    if (!url) return;
                    const cur = settingsDraft.latencyTestUrls || [];
                    if (!cur.includes(url)) {
                      patchSettings({
                        latencyTestUrls: [...cur, url],
                        latencyTestUrl: settingsDraft.latencyTestUrl || url,
                      });
                    }
                    setNewTestUrl('');
                  }}
                  placeholder="http://cp.cloudflare.com/generate_204"
                  className="font-mono flex-1"
                />
                <Button
                  onClick={() => {
                    const url = newTestUrl.trim();
                    if (!url) return;
                    const cur = settingsDraft.latencyTestUrls || [];
                    if (!cur.includes(url)) {
                      patchSettings({
                        latencyTestUrls: [...cur, url],
                        latencyTestUrl: settingsDraft.latencyTestUrl || url,
                      });
                    }
                    setNewTestUrl('');
                  }}
                >
                  添加
                </Button>
              </div>
              <div
                className="rounded-[6px] border divide-y"
                style={{ borderColor: token.colorBorderSecondary, backgroundColor: token.colorFillAlter }}
              >
                {(settingsDraft.latencyTestUrls && settingsDraft.latencyTestUrls.length > 0
                  ? settingsDraft.latencyTestUrls
                  : ['http://cp.cloudflare.com/generate_204']
                ).map((url) => {
                  const isDefault = (settingsDraft.latencyTestUrl || '') === url;
                  const list = settingsDraft.latencyTestUrls || [url];
                  return (
                    <div
                      key={url}
                      className="flex items-center justify-between gap-2 px-3 py-1.5"
                      style={{ borderColor: token.colorBorderSecondary }}
                    >
                      <span className="font-mono text-xs truncate" title={url}>
                        {url}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {isDefault ? (
                          <Tag color="blue" style={{ margin: 0 }}>
                            默认
                          </Tag>
                        ) : (
                          <Button
                            type="link"
                            size="small"
                            style={{ padding: 0, height: 'auto' }}
                            onClick={() => patchSettings({ latencyTestUrl: url })}
                          >
                            设为默认
                          </Button>
                        )}
                        <Button
                          type="text"
                          danger
                          size="small"
                          disabled={list.length <= 1}
                          onClick={() => {
                            const next = list.filter((u) => u !== url);
                            patchSettings({
                              latencyTestUrls: next,
                              latencyTestUrl: isDefault ? next[0] || '' : settingsDraft.latencyTestUrl,
                            });
                          }}
                        >
                          删除
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
        <div className="flex justify-end mt-4">
          <Button type="primary" onClick={() => onSaveSettings(settingsDraft)}>
            保存设置
          </Button>
        </div>
      </Card>
    </div>
  );
};

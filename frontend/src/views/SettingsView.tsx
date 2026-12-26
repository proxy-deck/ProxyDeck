import React, { useEffect, useState } from 'react';
import { Alert, Button, Input, InputNumber, Progress, Segmented, Select, Switch, Tag, Tooltip, useApp, useThemeToken } from '../components/ui';
import { Check, Copy, Cpu, Database, FolderOpen, Globe, Plus, Radio, RefreshCw, Sliders, Sparkles, Trash2 } from 'lucide-react';
import type { AppSettings, DNSConfig, GeoDBProgress, GeoDBStatus, ProxyGraph, ProxyNode, RuntimeInfo } from '../types';
import { api, isWailsRuntime } from '../api/client';
import { formatBytes, PRIMARY_COLORS } from '../utils/format';
import { defaultFlagFontId, FLAG_FONT_OPTIONS, flagFontStack, resolveFlagFont } from '../constants/flagFonts';

interface SettingsViewProps {
  settings: AppSettings;
  dnsConfig: DNSConfig;
  runtimeInfo: RuntimeInfo;
  proxies: ProxyNode[];
  proxyGraphs: ProxyGraph[];
  resolveTargetLabel: (id: string) => string;
  onSaveSettings: (s: AppSettings) => Promise<void>;
  onSaveDns: (d: DNSConfig) => Promise<void>;
  onAddDoh: (name: string, url: string) => Promise<void>;
  helperAction?: 'install' | 'uninstall' | null;
  onInstallHelper: () => Promise<void>;
  onUninstallHelper: () => Promise<void>;
}

const GEO_FILE_HINTS: Record<string, string> = {
  'Country.mmdb': 'IP 国家 / 地区库',
  'geoip.dat': 'GeoIP 分流规则库',
  'geosite.dat': 'GeoSite 域名规则库',
  'ASN.mmdb': 'ASN 自治系统库',
};

function formatGeoUpdatedAt(raw?: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  dnsConfig,
  runtimeInfo,
  proxies,
  proxyGraphs,
  resolveTargetLabel,
  onSaveSettings,
  onSaveDns,
  onAddDoh,
  helperAction = null,
  onInstallHelper,
  onUninstallHelper,
}) => {
  const { token } = useThemeToken();
  const { message } = useApp();
  const [dnsDraft, setDnsDraft] = useState<DNSConfig>(dnsConfig);
  const [settingsDraft, setSettingsDraft] = useState<AppSettings>(settings);
  const [newDohUrl, setNewDohUrl] = useState('');
  const [newTestUrl, setNewTestUrl] = useState('');
  const [geoStatus, setGeoStatus] = useState<GeoDBStatus | null>(null);
  const [geoProgress, setGeoProgress] = useState<GeoDBProgress | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [updatingGeo, setUpdatingGeo] = useState(false);

  useEffect(() => {
    setDnsDraft(dnsConfig);
  }, [dnsConfig]);

  useEffect(() => {
    setSettingsDraft(settings);
  }, [settings]);

  useEffect(() => {
    if (!isWailsRuntime()) return;
    api.rule.getGeoDBStatus().then(setGeoStatus).catch(() => {});
    return api.subscribeGeoDBProgress((p) => {
      setGeoProgress(p);
      if (p.stage === 'error' && p.message) {
        const msg = p.message;
        setGeoError((prev) => (prev && prev.includes(msg) ? prev : prev ? `${prev}\n${msg}` : msg));
      }
    });
  }, []);

  const handleUpdateGeoDB = async () => {
    if (!isWailsRuntime()) return;
    setUpdatingGeo(true);
    setGeoError(null);
    setGeoProgress({ stage: 'starting', fileTotal: 0, doneFiles: 0, downloaded: 0, total: 0, percent: 0 });
    try {
      const next = await api.rule.updateGeoDB();
      setGeoStatus(next);
      setGeoProgress({ stage: 'done', fileTotal: next?.files?.length || 0, doneFiles: next?.files?.length || 0, downloaded: 0, total: 0, percent: 100 });
      message.success('GeoDB 数据文件已更新');
    } catch (err) {
      const raw =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : (err as { message?: string } | null)?.message || JSON.stringify(err);
      const msg = raw && raw !== '{}' ? raw : '未知错误';
      setGeoError((prev) => (prev && prev.includes(msg) ? prev : prev ? `${prev}\n${msg}` : msg));
      setGeoProgress((prev) => (prev ? { ...prev, stage: 'error' } : null));
      message.error(`更新 GeoDB 失败：${msg}`);
    } finally {
      setUpdatingGeo(false);
      api.rule
        .getGeoDBStatus()
        .then(setGeoStatus)
        .catch(() => {});
    }
  };

  const handleCopyGeoDir = async () => {
    if (!geoStatus?.dir) return;
    try {
      await navigator.clipboard.writeText(geoStatus.dir);
      message.success('已复制数据库目录路径');
    } catch {
      message.error('复制路径失败');
    }
  };

  const geoFiles = geoStatus?.files || [];
  const geoTotalBytes = geoFiles.reduce((sum, f) => sum + (f.exists ? f.sizeBytes : 0), 0);
  const geoReadyCount = geoFiles.filter((f) => f.exists).length;

  const handleAddTestUrl = () => {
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
  };

  const patchSettings = async (partial: Partial<AppSettings>) => {
    const prev = settingsDraft;
    const next = { ...settingsDraft, ...partial };
    setSettingsDraft(next);
    try {
      await onSaveSettings(next);
    } catch {
      setSettingsDraft(prev);
    }
  };

  return (
    <div className="flex flex-col gap-4 w-full max-w-4xl mx-auto pb-6">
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
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <Sparkles className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            外观与主题
          </span>
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 space-y-4 text-xs">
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

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">主题强调色</div>
              <div className="opacity-60 mt-0.5">应用于导航高亮条、品牌图标及主要交互焦点</div>
            </div>
            <div className="flex items-center gap-2.5">
              {PRIMARY_COLORS.map((c) => {
                const selected = settingsDraft.primaryColor === c.hex;
                return (
                  <Tooltip key={c.hex} title={c.name}>
                    <button
                      type="button"
                      onClick={() => patchSettings({ primaryColor: c.hex })}
                      style={{ backgroundColor: c.hex }}
                      className={`w-6 h-6 rounded-full inline-flex items-center justify-center transition-transform cursor-pointer ${
                        selected ? 'ring-2 ring-offset-2 ring-black/30 scale-110' : 'hover:scale-105'
                      }`}
                    >
                      {selected && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          </div>

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {isWailsRuntime() && runtimeInfo.os === 'darwin' ? (
              <>
                <div>
                  <div className="font-medium">窗口按钮风格</div>
                  <div className="opacity-60 mt-0.5">macOS 已使用系统原生窗口控制按钮</div>
                </div>
                <span className="text-[11px] text-[var(--muted-foreground)]">系统原生</span>
              </>
            ) : (
              <>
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
              </>
            )}
          </div>

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">节点旗帜字体</div>
              <div className="opacity-60 mt-0.5">
                选择节点名称中国旗 emoji（如 🇦🇪 🇺🇸）的渲染字体，跟随系统将使用系统原生字体
              </div>
              <div className="opacity-60 mt-0.5">{resolveFlagFont(settingsDraft.flagFont, runtimeInfo.os).description}</div>
            </div>
            <div className="flex items-center gap-3">
              <span
                className="text-lg leading-none whitespace-nowrap"
                style={{ fontFamily: flagFontStack(settingsDraft.flagFont, runtimeInfo.os) }}
                aria-label="旗帜字体预览"
              >
                🇦🇪 🇦🇷 🇨🇳 🇺🇸 🇯🇵
              </span>
              <Select
                value={settingsDraft.flagFont || defaultFlagFontId(runtimeInfo.os)}
                onChange={(v) => patchSettings({ flagFont: String(v) })}
                style={{ width: 176 }}
                options={FLAG_FONT_OPTIONS.map((o) => ({ value: o.id, label: o.label }))}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Startup & Window */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <Sliders className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            常规与自启动
          </span>
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 space-y-3.5 text-xs">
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
                <Button
                  danger
                  size="small"
                  loading={helperAction === 'uninstall'}
                  disabled={Boolean(helperAction) && helperAction !== 'uninstall'}
                  onClick={onUninstallHelper}
                >
                  {helperAction === 'uninstall' ? '正在卸载…' : '卸载服务'}
                </Button>
              ) : null}
              <Button
                type="primary"
                size="small"
                loading={helperAction === 'install'}
                disabled={Boolean(helperAction) && helperAction !== 'install'}
                onClick={onInstallHelper}
              >
                {helperAction === 'install'
                  ? '正在安装…'
                  : runtimeInfo.helperInstalled
                    ? '重新安装 / 更新'
                    : '安装后台服务'}
              </Button>
            </div>
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">开机自动启动</div>
              <div className="opacity-60 mt-0.5">系统登录后自动拉起 ProxyDeck 客户端</div>
            </div>
            <Switch checked={settingsDraft.autoStart} onChange={(v) => patchSettings({ autoStart: v })} />
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">启动时自动接管流量（TUN）</div>
              <div className="opacity-60 mt-0.5">程序启动且后台服务运行中或具备管理员权限时自动开启 TUN + gVisor 协议栈</div>
            </div>
            <Switch checked={settingsDraft.autoStartTun} onChange={(v) => patchSettings({ autoStartTun: v })} />
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">启动时最小化到托盘</div>
              <div className="opacity-60 mt-0.5">程序启动后不弹出主窗口，静默驻留系统托盘</div>
            </div>
            <Switch checked={settingsDraft.startMinimized} onChange={(v) => patchSettings({ startMinimized: v })} />
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">任务栏显示实时网速</div>
              <div className="opacity-60 mt-0.5">在 Windows 任务栏系统托盘左侧显示上下行速率</div>
            </div>
            <Switch
              checked={settingsDraft.showTaskbarSpeed ?? true}
              onChange={(v) => patchSettings({ showTaskbarSpeed: v })}
            />
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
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
      </section>

      {/* DNS Engine Config */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <Globe className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            DNS 引擎配置
          </span>
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 space-y-4 text-xs">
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

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          <div className="flex items-center gap-2 font-medium">
            <Database className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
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
                  ...(proxyGraphs.length > 0
                    ? [
                        {
                          label: '代理图',
                          options: proxyGraphs.map((g) => ({ value: g.id, label: `${g.name} (${g.kind === 'chain' ? 'Chain' : 'LB'})` })),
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
            <div className="md:col-span-2 px-3 py-2 rounded-[6px] bg-emerald-500/[0.08] text-xs text-emerald-700 dark:text-emerald-400">
              当前 DoH 请求将经由 <strong>{resolveTargetLabel(dnsDraft.dohProxyId)}</strong> 转发，查询结果在本地缓存{' '}
              {dnsDraft.cacheMinTtl}s ~ {dnsDraft.cacheMaxTtl}s。
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <Button type="primary" onClick={() => onSaveDns(dnsDraft)}>
              保存 DNS 配置
            </Button>
          </div>
        </div>
      </section>

      {/* GeoDB */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <Database className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            GeoDB 数据库
          </span>
          {geoStatus ? (
            geoStatus.ready ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                已就绪
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                缺少文件
              </span>
            )
          ) : null}
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 flex flex-col gap-3.5 text-xs">
          {/* Header row: description + primary action */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium" style={{ color: token.colorText }}>
                GeoIP / GeoSite / ASN 数据库文件
              </div>
              <div className="mt-0.5" style={{ color: token.colorTextSecondary }}>
                用于分流规则中的地理库与 ASN 匹配
              </div>
            </div>
            <Button
              type="primary"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${updatingGeo ? 'animate-spin' : ''}`} />}
              loading={updatingGeo}
              disabled={!isWailsRuntime()}
              onClick={handleUpdateGeoDB}
              className="shrink-0 self-start sm:self-auto"
            >
              {updatingGeo ? '正在下载…' : geoStatus && !geoStatus.ready ? '下载 GeoDB' : '下载 / 更新 GeoDB'}
            </Button>
          </div>

          {/* 2x2 borderless file grid */}
          {geoFiles.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {geoFiles.map((f) => {
                const updatedLabel = formatGeoUpdatedAt(f.updatedAt);
                const hint = GEO_FILE_HINTS[f.name];
                const isActiveFile = updatingGeo && geoProgress?.file === f.name;
                return (
                  <div
                    key={f.name}
                    className={`flex items-start justify-between gap-3 px-3 py-2.5 rounded-[8px] bg-zinc-50/90 dark:bg-white/[0.03] transition-colors ${
                      isActiveFile ? 'ring-1 ring-[var(--primary)]/50' : ''
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 mt-1.5 ${
                          f.exists ? 'bg-emerald-500' : 'bg-amber-500'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="font-mono font-medium truncate" style={{ color: token.colorText }}>
                          {f.name}
                        </div>
                        {hint && (
                          <div className="text-[11px] mt-0.5 truncate" style={{ color: token.colorTextSecondary }}>
                            {hint}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col items-end shrink-0 text-right">
                      {f.exists ? (
                        <span className="font-mono tabular-nums font-medium text-emerald-600 dark:text-emerald-400">
                          {formatBytes(f.sizeBytes)}
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          未下载
                        </span>
                      )}
                      {f.exists && updatedLabel && (
                        <span
                          className="font-mono tabular-nums text-[11px] mt-0.5"
                          style={{ color: token.colorTextTertiary }}
                        >
                          {updatedLabel}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {updatingGeo && (
            <div className="px-3 py-2.5 rounded-[8px] bg-zinc-50/90 dark:bg-white/[0.03] flex flex-col gap-1.5">
              <Progress
                percent={geoProgress?.percent ?? 0}
                status={geoProgress?.stage === 'error' ? 'exception' : 'active'}
                size="small"
              />
              <div className="font-mono text-[11px]" style={{ color: token.colorTextSecondary }}>
                {geoProgress?.stage === 'starting'
                  ? '正在准备下载…'
                  : geoProgress?.file
                    ? `正在下载 ${geoProgress.file}（${geoProgress.fileIndex || 1}/${geoProgress.fileTotal || '?'}）`
                    : '正在下载…'}
                {geoProgress && geoProgress.total > 0
                  ? ` · ${formatBytes(geoProgress.downloaded)} / ${formatBytes(geoProgress.total)}`
                  : ''}
              </div>
            </div>
          )}

          {geoError && (
            <Alert
              type="error"
              showIcon
              message="GeoDB 下载失败"
              description={<span className="whitespace-pre-wrap break-all font-mono">{geoError}</span>}
            />
          )}

          {/* Footer: path + summary */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-black/[0.05] dark:border-white/[0.06]">
            <div className="flex items-center gap-1.5 min-w-0" style={{ color: token.colorTextSecondary }}>
              <FolderOpen className="w-3.5 h-3.5 shrink-0 opacity-70" />
              <Tooltip title={geoStatus?.dir || '未初始化'}>
                <span className="font-mono text-[11px] truncate">{geoStatus?.dir || '未初始化'}</span>
              </Tooltip>
              {geoStatus?.dir && (
                <Tooltip title="复制路径">
                  <button
                    type="button"
                    onClick={handleCopyGeoDir}
                    className="p-0.5 rounded hover:opacity-100 opacity-60 transition-opacity cursor-pointer shrink-0"
                    style={{ color: token.colorTextSecondary }}
                    aria-label="复制数据库目录路径"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                </Tooltip>
              )}
            </div>
            {geoFiles.length > 0 && (
              <div
                className="font-mono tabular-nums text-[11px] shrink-0"
                style={{ color: token.colorTextTertiary }}
              >
                {geoReadyCount}/{geoFiles.length} 已就绪 · 共 {formatBytes(geoTotalBytes)}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Kernel & Logs */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <Cpu className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            内核与日志参数
          </span>
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 flex flex-col gap-5 text-xs">
          {/* Section 1: Network & Log Limits */}
          <div className="flex flex-col gap-3">
            <div className="font-medium" style={{ color: token.colorText }}>
              网络与日志
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
              <div>
                <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                  TUN 虚拟网卡名
                </div>
                <Input
                  value={settingsDraft.tunName}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, tunName: e.target.value })}
                  placeholder="utun"
                  className="font-mono"
                />
                <div className="text-[11px] mt-1" style={{ color: token.colorTextTertiary }}>
                  macOS 填 utun 或留空自动分配
                </div>
              </div>
              <div>
                <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                  MTU 大小
                </div>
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
                <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                  连接 / DNS 日志上限
                </div>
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
                <div className="text-[11px] mt-1" style={{ color: token.colorTextTertiary }}>
                  SQLite 本地持久化上限
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          {/* Section 2: Latency Test & Health Check */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="font-medium" style={{ color: token.colorText }}>
                  测速与健康检测
                </div>
                <div className="mt-0.5" style={{ color: token.colorTextSecondary }}>
                  新建代理组时可从下方 URL 列表中选择检测地址
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span style={{ color: token.colorTextSecondary }}>超时</span>
                <InputNumber
                  min={1}
                  max={60}
                  className="font-mono"
                  style={{ width: 92 }}
                  suffix="秒"
                  value={settingsDraft.latencyTestTimeoutSec || 5}
                  onChange={(v) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      latencyTestTimeoutSec: Math.max(1, Math.min(60, Math.round(Number(v) || 5))),
                    })
                  }
                />
              </div>
            </div>

            <div className="flex gap-2">
              <Input
                value={newTestUrl}
                onChange={(e) => setNewTestUrl(e.target.value)}
                onPressEnter={handleAddTestUrl}
                placeholder="http://cp.cloudflare.com/generate_204"
                className="font-mono flex-1"
              />
              <Button icon={<Plus className="w-3.5 h-3.5" />} onClick={handleAddTestUrl}>
                添加
              </Button>
            </div>

            <div className="rounded-[8px] bg-zinc-50/90 dark:bg-white/[0.03] divide-y divide-black/[0.05] dark:divide-white/[0.05] overflow-hidden">
              {(settingsDraft.latencyTestUrls && settingsDraft.latencyTestUrls.length > 0
                ? settingsDraft.latencyTestUrls
                : ['http://cp.cloudflare.com/generate_204']
              ).map((url) => {
                const isDefault = (settingsDraft.latencyTestUrl || '') === url;
                const list = settingsDraft.latencyTestUrls || [url];
                return (
                  <div
                    key={url}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          backgroundColor: isDefault ? settingsDraft.primaryColor : 'transparent',
                          border: isDefault ? 'none' : `1.5px solid ${token.colorBorder}`,
                        }}
                      />
                      <Tooltip title={url}>
                        <span
                          className="font-mono text-xs truncate"
                          style={{ color: isDefault ? token.colorText : token.colorTextSecondary }}
                        >
                          {url}
                        </span>
                      </Tooltip>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {isDefault ? (
                        <span className="text-[11px] font-medium text-[var(--info-text)]">
                          默认
                        </span>
                      ) : (
                        <Button
                          type="link"
                          size="small"
                          style={{ padding: '0 4px', height: 'auto', fontSize: 12 }}
                          onClick={() => patchSettings({ latencyTestUrl: url })}
                        >
                          设为默认
                        </Button>
                      )}
                      <Tooltip title={list.length <= 1 ? '至少保留一个检测地址' : '删除'}>
                        <button
                          type="button"
                          disabled={list.length <= 1}
                          onClick={() => {
                            const next = list.filter((u) => u !== url);
                            patchSettings({
                              latencyTestUrls: next,
                              latencyTestUrl: isDefault ? next[0] || '' : settingsDraft.latencyTestUrl,
                            });
                          }}
                          aria-label="删除检测地址"
                          className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 disabled:opacity-35 disabled:pointer-events-none transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-black/[0.05] dark:border-white/[0.06]">
            <span className="text-[11px]" style={{ color: token.colorTextTertiary }}>
              修改网卡名、MTU、日志上限或测速超时后需点击保存；URL 列表变更即时生效
            </span>
            <Button type="primary" onClick={() => onSaveSettings(settingsDraft)} className="shrink-0 self-end sm:self-auto">
              保存设置
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
};

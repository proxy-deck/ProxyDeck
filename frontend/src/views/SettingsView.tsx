import React, { useEffect, useState } from 'react';
import { Alert, Button, Input, InputNumber, Progress, Segmented, Select, Switch, Tag, Tooltip, useApp, useThemeToken } from '../components/ui';
import { Activity, ArrowUpCircle, Check, Copy, Cpu, Database, ExternalLink, FolderOpen, Globe, Radio, RefreshCw, Sliders, Sparkles, Trash2 } from 'lucide-react';
import type { AppSettings, DNSConfig, DNSTestResult, GeoDBProgress, GeoDBStatus, ProxyGraph, ProxyNode, RuntimeInfo } from '../types';
import { api, isWailsRuntime, openExternalUrl } from '../api/client';
import { useUIStore } from '../stores';
import { formatBytes, PRIMARY_COLORS } from '../utils/format';
import { DEFAULT_SETTINGS } from '../constants/defaults';
import { defaultFlagFontId, FLAG_FONT_OPTIONS, flagFontStack, resolveFlagFont } from '../constants/flagFonts';
import { BackupSection } from './BackupSection';
import { detectSystemLocale, NATIVE_LOCALE_NAMES, SUPPORTED_LOCALES, useI18n } from '../i18n';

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
  onDeleteDoh: (id: string) => Promise<void>;
  helperAction?: 'install' | 'uninstall' | null;
  onInstallHelper: () => Promise<void>;
  onUninstallHelper: () => Promise<void>;
  onConfigRestored: () => Promise<void>;
}

const GEO_FILE_HINT_KEYS: Record<
  string,
  'settings.geoHintCountry' | 'settings.geoHintGeoip' | 'settings.geoHintGeosite' | 'settings.geoHintAsn'
> = {
  'Country.mmdb': 'settings.geoHintCountry',
  'geoip.dat': 'settings.geoHintGeoip',
  'geosite.dat': 'settings.geoHintGeosite',
  'ASN.mmdb': 'settings.geoHintAsn',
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
  onDeleteDoh,
  helperAction = null,
  onInstallHelper,
  onUninstallHelper,
  onConfigRestored,
}) => {
  const { token } = useThemeToken();
  const { message } = useApp();
  const { t } = useI18n();
  const detectedLocale = detectSystemLocale();
  const [dnsDraft, setDnsDraft] = useState<DNSConfig>(dnsConfig);
  const [settingsDraft, setSettingsDraft] = useState<AppSettings>(settings);
  const [newDohUrl, setNewDohUrl] = useState('');
  const [testDomain, setTestDomain] = useState('');
  const [testQType, setTestQType] = useState<'A' | 'AAAA'>('A');
  const [testingDns, setTestingDns] = useState(false);
  const [dnsTestResult, setDnsTestResult] = useState<DNSTestResult | null>(null);
  const [urlTestProxyId, setUrlTestProxyId] = useState<string>(dnsConfig.dohProxyId || 'DIRECT');
  const [testingUrl, setTestingUrl] = useState(false);
  const [urlTestResult, setUrlTestResult] = useState<{
    url: string;
    proxyLabel: string;
    status: string;
    latency: number;
    error?: string;
  } | null>(null);
  const [geoStatus, setGeoStatus] = useState<GeoDBStatus | null>(null);
  const [geoProgress, setGeoProgress] = useState<GeoDBProgress | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [updatingGeo, setUpdatingGeo] = useState(false);
  const updateInfo = useUIStore((s) => s.updateInfo);
  const updateChecking = useUIStore((s) => s.updateChecking);
  const updateError = useUIStore((s) => s.updateError);
  const setUpdateInfo = useUIStore((s) => s.setUpdateInfo);
  const setUpdateChecking = useUIStore((s) => s.setUpdateChecking);
  const setUpdateError = useUIStore((s) => s.setUpdateError);
  const setUpdateCheckedAt = useUIStore((s) => s.setUpdateCheckedAt);

  const handleCheckForUpdates = async () => {
    if (!isWailsRuntime()) {
      message.info(t('settings.updateDesktopOnly'));
      return;
    }
    setUpdateChecking(true);
    setUpdateError(null);
    try {
      const res = await api.app.checkForUpdates();
      setUpdateInfo(res);
      setUpdateCheckedAt(Date.now());
      if (res.hasUpdate) {
        message.success(t('settings.updateAvailableTitle', { version: res.latestVersion }));
        await openExternalUrl(res.releaseUrl);
      } else {
        message.success(t('settings.updateUpToDate'));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateError(msg);
      message.error(t('settings.updateCheckFailed', { error: msg }));
    } finally {
      setUpdateChecking(false);
    }
  };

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
      message.success(t('settings.geoUpdated'));
    } catch (err) {
      const raw =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : (err as { message?: string } | null)?.message || JSON.stringify(err);
      const msg = raw && raw !== '{}' ? raw : t('common.unknownError');
      setGeoError((prev) => (prev && prev.includes(msg) ? prev : prev ? `${prev}\n${msg}` : msg));
      setGeoProgress((prev) => (prev ? { ...prev, stage: 'error' } : null));
      message.error(t('settings.geoUpdateFailed', { error: msg }));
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
      message.success(t('settings.geoDirCopied'));
    } catch {
      message.error(t('settings.geoDirCopyFailed'));
    }
  };

  const geoFiles = geoStatus?.files || [];
  const geoTotalBytes = geoFiles.reduce((sum, f) => sum + (f.exists ? f.sizeBytes : 0), 0);
  const geoReadyCount = geoFiles.filter((f) => f.exists).length;

  const handleTestDns = async () => {
    const domain = testDomain.trim();
    if (!domain) {
      message.warning(t('settings.dohTestEmptyWarn'));
      return;
    }
    if (!isWailsRuntime()) {
      message.info(t('settings.dohTestDesktopOnly'));
      return;
    }
    setTestingDns(true);
    try {
      const res = await api.dns.testResolve(domain, testQType, dnsDraft);
      setDnsTestResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setDnsTestResult({
        domain,
        qtype: testQType,
        dohUrl: dnsDraft.dohServers.find((s) => s.id === dnsDraft.selectedDohId)?.url || '',
        proxy: resolveTargetLabel(dnsDraft.dohProxyId),
        latencyMs: 0,
        status: 'error',
        error: msg || t('common.unknownError'),
      });
    } finally {
      setTestingDns(false);
    }
  };

  const handleTestLatencyUrl = async (targetUrl: string) => {
    if (!isWailsRuntime()) {
      message.info(t('settings.urlTestDesktopOnly'));
      return;
    }
    const proxyId = urlTestProxyId || 'DIRECT';
    const proxyLabel = resolveTargetLabel(proxyId);
    const timeoutSec = settingsDraft.latencyTestTimeoutSec || 5;
    setTestingUrl(true);
    try {
      const res = await api.proxy.testUrl(proxyId, targetUrl, timeoutSec);
      setUrlTestResult({
        url: targetUrl,
        proxyLabel,
        status: res.status,
        latency: res.latency,
        error: res.error,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUrlTestResult({
        url: targetUrl,
        proxyLabel,
        status: 'timeout',
        latency: -1,
        error: msg || t('settings.urlTestFailed'),
      });
    } finally {
      setTestingUrl(false);
    }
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
          {t('settings.title')}
        </h1>
        <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
          {t('settings.subtitle', {
            os: runtimeInfo.os,
            role: runtimeInfo.isElevated ? t('settings.roleElevated') : t('settings.roleStandard'),
          })}
        </p>
      </div>

      {/* Appearance */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <Sparkles className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            {t('settings.sectionAppearance')}
          </span>
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 space-y-4 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">{t('settings.language')}</div>
              <div className="opacity-60 mt-0.5">{t('settings.languageDesc')}</div>
            </div>
            <Select
              value={settingsDraft.language || 'system'}
              onChange={(v) => patchSettings({ language: String(v) })}
              style={{ width: 220 }}
              options={[
                {
                  value: 'system',
                  label: t('settings.languageSystem', { lang: NATIVE_LOCALE_NAMES[detectedLocale] }),
                },
                ...SUPPORTED_LOCALES.map((loc) => ({
                  value: loc,
                  label: NATIVE_LOCALE_NAMES[loc],
                })),
              ]}
            />
          </div>

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">{t('settings.themeMode')}</div>
              <div className="opacity-60 mt-0.5">{t('settings.themeModeDesc')}</div>
            </div>
            <Segmented
              value={settingsDraft.themeMode}
              onChange={(v) => patchSettings({ themeMode: String(v) })}
              options={[
                { value: 'light', label: t('settings.themeLight') },
                { value: 'dark', label: t('settings.themeDark') },
                { value: 'system', label: t('settings.themeSystem') },
              ]}
            />
          </div>

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">{t('settings.primaryColor')}</div>
              <div className="opacity-60 mt-0.5">{t('settings.primaryColorDesc')}</div>
            </div>
            <div className="flex items-center gap-2.5">
              {PRIMARY_COLORS.map((c) => {
                const selected = settingsDraft.primaryColor === c.hex;
                return (
                  <Tooltip key={c.hex} title={t(c.nameKey)}>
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

          {runtimeInfo.os !== 'darwin' && (
            <>
              <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="font-medium">{t('settings.windowStyle')}</div>
                  <div className="opacity-60 mt-0.5">{t('settings.windowStyleDesc')}</div>
                </div>
                <Segmented
                  value={settingsDraft.windowPlatform}
                  onChange={(v) => patchSettings({ windowPlatform: String(v) })}
                  options={[
                    { value: 'auto', label: t('settings.windowAuto') },
                    { value: 'mac', label: t('settings.windowMac') },
                    { value: 'win', label: t('settings.windowWin') },
                  ]}
                />
              </div>
            </>
          )}

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium">{t('settings.flagFont')}</div>
              <div className="opacity-60 mt-0.5">
                {t('settings.flagFontDesc')}
              </div>
              <div className="opacity-60 mt-0.5">{t(resolveFlagFont(settingsDraft.flagFont, runtimeInfo.os).descriptionKey)}</div>
            </div>
            <div className="flex items-center gap-3">
              <span
                className="text-lg leading-none whitespace-nowrap"
                style={{ fontFamily: flagFontStack(settingsDraft.flagFont, runtimeInfo.os) }}
                aria-label={t('settings.flagFontPreviewAria')}
              >
                🇦🇪 🇦🇷 🇨🇳 🇺🇸 🇯🇵
              </span>
              <Select
                value={settingsDraft.flagFont || defaultFlagFontId(runtimeInfo.os)}
                onChange={(v) => patchSettings({ flagFont: String(v) })}
                style={{ width: 176 }}
                options={FLAG_FONT_OPTIONS.map((o) => ({ value: o.id, label: o.labelKey ? t(o.labelKey) : o.label }))}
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
            {t('settings.sectionGeneral')}
          </span>
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 space-y-3.5 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium flex items-center gap-2">
                <span>{t('settings.helperTitle')}</span>
                {runtimeInfo.helperRunning ? (
                  runtimeInfo.helperOutdated || runtimeInfo.helperAuthError ? (
                    <Tag color="orange" style={{ margin: 0 }}>{t('settings.helperOutdated')}</Tag>
                  ) : (
                    <Tag color="green" style={{ margin: 0 }}>{t('settings.helperRunning')}</Tag>
                  )
                ) : runtimeInfo.helperInstalled ? (
                  <Tag color="orange" style={{ margin: 0 }}>{t('settings.helperStopped')}</Tag>
                ) : (
                  <Tag style={{ margin: 0 }}>{t('settings.helperNotInstalled')}</Tag>
                )}
              </div>
              <div className="opacity-60 mt-0.5">
                {runtimeInfo.helperRunning && (runtimeInfo.helperOutdated || runtimeInfo.helperAuthError)
                  ? t('settings.helperOutdatedDesc')
                  : t('settings.helperDesc')}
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
                  {helperAction === 'uninstall' ? t('settings.helperUninstalling') : t('settings.helperUninstall')}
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
                  ? t('settings.helperInstalling')
                  : runtimeInfo.helperInstalled
                    ? t('settings.helperReinstall')
                    : t('settings.helperInstall')}
              </Button>
            </div>
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">{t('settings.autoStart')}</div>
              <div className="opacity-60 mt-0.5">{t('settings.autoStartDesc')}</div>
            </div>
            <Switch checked={settingsDraft.autoStart} onChange={(v) => patchSettings({ autoStart: v })} />
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">{t('settings.autoStartTun')}</div>
              <div className="opacity-60 mt-0.5">{t('settings.autoStartTunDesc')}</div>
            </div>
            <Switch checked={settingsDraft.autoStartTun} onChange={(v) => patchSettings({ autoStartTun: v })} />
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">{t('settings.startMinimized')}</div>
              <div className="opacity-60 mt-0.5">{t('settings.startMinimizedDesc')}</div>
            </div>
            <Switch checked={settingsDraft.startMinimized} onChange={(v) => patchSettings({ startMinimized: v })} />
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">
                {runtimeInfo.os === 'darwin' ? t('settings.showSpeedMac') : t('settings.showSpeedWin')}
              </div>
              <div className="opacity-60 mt-0.5">
                {runtimeInfo.os === 'darwin'
                  ? t('settings.showSpeedMacDesc')
                  : t('settings.showSpeedWinDesc')}
              </div>
            </div>
            <Switch
              checked={settingsDraft.showTaskbarSpeed ?? true}
              onChange={(v) => patchSettings({ showTaskbarSpeed: v })}
            />
          </div>
          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium">{t('settings.closeAction')}</div>
              <div className="opacity-60 mt-0.5">{t('settings.closeActionDesc')}</div>
            </div>
            <Select
              className="w-64"
              value={settingsDraft.closeAction}
              onChange={(v) => patchSettings({ closeAction: v })}
              options={[
                { value: 'tray', label: t('settings.closeTray') },
                { value: 'quit', label: t('settings.closeQuit') },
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
            {t('settings.sectionDns')}
          </span>
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 space-y-4 text-xs">
          <div className="flex items-center gap-2 font-medium">
            <Radio className="w-3.5 h-3.5" style={{ color: token.colorPrimary }} />
            <span>{t('settings.dnsFakeIpTitle')}</span>
            {dnsDraft.mode === 'fake-ip' && <Tag color="blue" style={{ margin: 0 }}>{t('common.inEffect')}</Tag>}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="mb-1.5 opacity-75">{t('settings.fakeIpCidr')}</div>
              <Input
                value={dnsDraft.fakeIpCidr}
                onChange={(e) => setDnsDraft({ ...dnsDraft, fakeIpCidr: e.target.value })}
                className="font-mono"
              />
            </div>
            <div>
              <div className="mb-1.5 opacity-75">{t('settings.fakeIpPoolSize')}</div>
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
            <span>{t('settings.dnsDohTitle')}</span>
            {dnsDraft.mode === 'local-doh' && <Tag color="green" style={{ margin: 0 }}>{t('common.inEffect')}</Tag>}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="mb-1.5 opacity-75">{t('settings.dohProxy')}</div>
              <Select
                className="w-full"
                value={dnsDraft.dohProxyId}
                onChange={(v) => setDnsDraft({ ...dnsDraft, dohProxyId: v })}
                options={[
                  { value: 'DIRECT', label: t('settings.directNoProxy') },
                  ...(proxyGraphs.length > 0
                    ? [
                        {
                          label: t('subnav.groups'),
                          options: proxyGraphs.map((g) => ({ value: g.id, label: `${g.name} (${g.kind === 'chain' ? 'Chain' : 'LB'})` })),
                        },
                      ]
                    : []),
                  ...(proxies.length > 0
                    ? [
                        {
                          label: t('subnav.nodes'),
                          options: proxies.map((p) => ({ value: p.id, label: `${p.name} (${p.protocol})` })),
                        },
                      ]
                    : []),
                ]}
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <div className="mb-1.5 opacity-75">{t('settings.ttlDefault')}</div>
                <InputNumber
                  min={1}
                  className="w-full font-mono"
                  value={dnsDraft.cacheDefaultTtl}
                  onChange={(v) => setDnsDraft({ ...dnsDraft, cacheDefaultTtl: Number(v) || 300 })}
                />
              </div>
              <div>
                <div className="mb-1.5 opacity-75">{t('settings.ttlMin')}</div>
                <InputNumber
                  min={1}
                  className="w-full font-mono"
                  value={dnsDraft.cacheMinTtl}
                  onChange={(v) => setDnsDraft({ ...dnsDraft, cacheMinTtl: Number(v) || 60 })}
                />
              </div>
              <div>
                <div className="mb-1.5 opacity-75">{t('settings.ttlMax')}</div>
                <InputNumber
                  min={1}
                  className="w-full font-mono"
                  value={dnsDraft.cacheMaxTtl}
                  onChange={(v) => setDnsDraft({ ...dnsDraft, cacheMaxTtl: Number(v) || 3600 })}
                />
              </div>
            </div>
            <div>
              <div className="mb-1.5 opacity-75">{t('settings.dohServers')}</div>
              <div className="flex gap-2">
                <Select
                  showSearch
                  className="flex-1 min-w-0 font-mono"
                  value={dnsDraft.selectedDohId}
                  onChange={(v) => setDnsDraft({ ...dnsDraft, selectedDohId: v })}
                  options={dnsDraft.dohServers.map((s) => ({ value: s.id, label: `${s.name} — ${s.url}` }))}
                />
                <Tooltip
                  title={
                    dnsDraft.selectedDohId.startsWith('doh-')
                      ? t('settings.deleteCustomDoh')
                      : t('settings.builtinDohNoDelete')
                  }
                >
                  <Button
                    disabled={!dnsDraft.selectedDohId.startsWith('doh-')}
                    icon={<Trash2 className="w-3.5 h-3.5" />}
                    aria-label={t('settings.deleteCustomDoh')}
                    onClick={() => onDeleteDoh(dnsDraft.selectedDohId)}
                  />
                </Tooltip>
              </div>
            </div>
            <div>
              <div className="mb-1.5 opacity-75">{t('settings.addCustomDoh')}</div>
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
                    await onAddDoh(t('settings.customDohName'), newDohUrl.trim());
                    setNewDohUrl('');
                  }}
                >
                  {t('settings.addAndSelect')}
                </Button>
              </div>
            </div>
            <div className="md:col-span-2 px-3 py-2 rounded-[6px] bg-emerald-500/[0.08] text-xs text-emerald-700 dark:text-emerald-400">
              {t('settings.dohCurrentHintPrefix')}<strong>{resolveTargetLabel(dnsDraft.dohProxyId)}</strong>{t('settings.dohCurrentHintMid')}
              {dnsDraft.cacheMinTtl}s ~ {dnsDraft.cacheMaxTtl}s.
            </div>
          </div>

          <div className="border-t border-black/[0.05] dark:border-white/[0.06]" />

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium">
                <Activity className="w-3.5 h-3.5" style={{ color: token.colorPrimary }} />
                <span>{t('settings.dohTestTitle')}</span>
              </div>
              <span className="text-[11px]" style={{ color: token.colorTextTertiary }}>
                {t('settings.dohTestDesc')}
              </span>
            </div>
            <div className="flex gap-2">
              <Input
                value={testDomain}
                onChange={(e) => setTestDomain(e.target.value)}
                onPressEnter={handleTestDns}
                placeholder={t('settings.dohTestPlaceholder')}
                className="font-mono flex-1"
              />
              <Select
                className="w-24 font-mono shrink-0"
                value={testQType}
                onChange={(v) => setTestQType(v === 'AAAA' ? 'AAAA' : 'A')}
                options={[
                  { value: 'A', label: 'A' },
                  { value: 'AAAA', label: 'AAAA' },
                ]}
              />
              <Button
                loading={testingDns}
                disabled={!testDomain.trim()}
                onClick={handleTestDns}
                className="shrink-0"
              >
                {testingDns ? t('settings.dohTestRunning') : t('settings.dohTestBtn')}
              </Button>
            </div>

            {dnsTestResult && (
              <div
                className={`rounded-[8px] border px-3 py-2.5 space-y-2 ${
                  dnsTestResult.status === 'ok'
                    ? 'border-emerald-500/20 bg-emerald-500/[0.06]'
                    : 'border-rose-500/25 bg-rose-500/[0.06]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <Tag color={dnsTestResult.status === 'ok' ? 'green' : 'red'} style={{ margin: 0 }}>
                      {dnsTestResult.status === 'ok' ? t('settings.dohTestOk') : t('settings.dohTestFail')}
                    </Tag>
                    <span className="font-mono font-medium truncate" style={{ color: token.colorText }}>
                      {dnsTestResult.domain}
                    </span>
                    <span className="font-mono text-[11px]" style={{ color: token.colorTextSecondary }}>
                      {dnsTestResult.qtype}
                      {dnsTestResult.rcode ? ` · ${dnsTestResult.rcode}` : ''}
                    </span>
                    <span className="text-[11px] truncate" style={{ color: token.colorTextTertiary }}>
                      {t('settings.viaProxy', { proxy: dnsTestResult.proxy })}
                    </span>
                  </div>
                  <span
                    className={`font-mono tabular-nums font-semibold shrink-0 ${
                      dnsTestResult.status !== 'ok'
                        ? 'text-rose-600 dark:text-rose-400'
                        : dnsTestResult.latencyMs < 150
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : dnsTestResult.latencyMs < 500
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {dnsTestResult.latencyMs} ms
                  </span>
                </div>

                {dnsTestResult.status === 'ok' ? (
                  dnsTestResult.answers && dnsTestResult.answers.length > 0 ? (
                    <div className="rounded-[6px] bg-black/[0.03] dark:bg-black/20 divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden">
                      {dnsTestResult.answers.map((ans, idx) => (
                        <div key={`${ans.type}-${ans.value}-${idx}`} className="flex items-center justify-between gap-3 px-2.5 py-1.5 font-mono">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.08] shrink-0"
                              style={{ color: token.colorTextSecondary }}
                            >
                              {ans.type}
                            </span>
                            <span className="truncate select-all" style={{ color: token.colorText }}>
                              {ans.value}
                            </span>
                          </div>
                          <span className="text-[11px] tabular-nums shrink-0" style={{ color: token.colorTextTertiary }}>
                            TTL {ans.ttl}s
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11px]" style={{ color: token.colorTextSecondary }}>
                      {t('settings.dohTestNoRecords', { rcode: dnsTestResult.rcode || 'NOERROR' })}
                    </div>
                  )
                ) : (
                  <div className="font-mono text-[11px] break-all text-rose-600 dark:text-rose-400">
                    {dnsTestResult.error}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end pt-1">
            <Button type="primary" onClick={() => onSaveDns(dnsDraft)}>
              {t('settings.saveDns')}
            </Button>
          </div>
        </div>
      </section>

      {/* Cloud Backup & Restore */}
      <BackupSection
        primaryColor={settingsDraft.primaryColor}
        onConfigRestored={onConfigRestored}
      />

      {/* GeoDB */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <Database className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            {t('settings.sectionGeo')}
          </span>
          {geoStatus ? (
            geoStatus.ready ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                {t('common.ready')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                {t('settings.geoMissing')}
              </span>
            )
          ) : null}
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 flex flex-col gap-3.5 text-xs">
          {/* Header row: description + summary */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="font-medium" style={{ color: token.colorText }}>
                {t('settings.geoTitle')}
              </div>
              <div className="mt-0.5" style={{ color: token.colorTextSecondary }}>
                {t('settings.geoDesc')}
              </div>
            </div>
            {geoFiles.length > 0 && (
              <div
                className="font-mono tabular-nums text-[11px] shrink-0"
                style={{ color: token.colorTextTertiary }}
              >
                {t('settings.geoSummary', {
                  ready: geoReadyCount,
                  total: geoFiles.length,
                  size: formatBytes(geoTotalBytes),
                })}
              </div>
            )}
          </div>

          {/* 2x2 borderless file grid */}
          {geoFiles.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {geoFiles.map((f) => {
                const updatedLabel = formatGeoUpdatedAt(f.updatedAt);
                const hintKey = GEO_FILE_HINT_KEYS[f.name];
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
                        {hintKey && (
                          <div className="text-[11px] mt-0.5 truncate" style={{ color: token.colorTextSecondary }}>
                            {t(hintKey)}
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
                          {t('settings.geoNotDownloaded')}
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
                  ? t('settings.geoPreparing')
                  : geoProgress?.file
                    ? t('settings.geoDownloadingFile', {
                        file: geoProgress.file,
                        index: geoProgress.fileIndex || 1,
                        total: geoProgress.fileTotal || '?',
                      })
                    : t('settings.geoDownloading')}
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
              message={t('settings.geoFailedTitle')}
              description={<span className="whitespace-pre-wrap break-all font-mono">{geoError}</span>}
            />
          )}

          {/* Footer: path + primary action */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-black/[0.05] dark:border-white/[0.06]">
            <div className="flex items-center gap-1.5 min-w-0" style={{ color: token.colorTextSecondary }}>
              <FolderOpen className="w-3.5 h-3.5 shrink-0 opacity-70" />
              <Tooltip title={geoStatus?.dir || t('settings.geoNotInit')}>
                <span className="font-mono text-[11px] truncate">{geoStatus?.dir || t('settings.geoNotInit')}</span>
              </Tooltip>
              {geoStatus?.dir && (
                <Tooltip title={t('settings.copyPath')}>
                  <button
                    type="button"
                    onClick={handleCopyGeoDir}
                    className="p-0.5 rounded hover:opacity-100 opacity-60 transition-opacity cursor-pointer shrink-0"
                    style={{ color: token.colorTextSecondary }}
                    aria-label={t('settings.copyGeoDirAria')}
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                </Tooltip>
              )}
            </div>
            <Button
              type="primary"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${updatingGeo ? 'animate-spin' : ''}`} />}
              loading={updatingGeo}
              disabled={!isWailsRuntime()}
              onClick={handleUpdateGeoDB}
              className="shrink-0 self-end sm:self-auto"
            >
              {updatingGeo ? t('settings.geoDownloading') : geoStatus && !geoStatus.ready ? t('settings.geoDownload') : t('settings.geoUpdate')}
            </Button>
          </div>
        </div>
      </section>

      {/* Kernel & Logs */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <Cpu className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            {t('settings.sectionKernel')}
          </span>
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 flex flex-col gap-5 text-xs">
          {/* Section 1: Network & Log Limits */}
          <div className="flex flex-col gap-3">
            <div className="font-medium" style={{ color: token.colorText }}>
              {t('settings.networkAndLogs')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
              <div>
                <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                  {t('settings.tunName')}
                </div>
                <Input
                  value={settingsDraft.tunName}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, tunName: e.target.value })}
                  placeholder="utun"
                  className="font-mono"
                />
                <div className="text-[11px] mt-1" style={{ color: token.colorTextTertiary }}>
                  {t('settings.tunNameHint')}
                </div>
              </div>
              <div>
                <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                  {t('settings.mtuSize')}
                </div>
                <Select
                  className="w-full font-mono"
                  value={settingsDraft.tunMtu}
                  onChange={(v) => setSettingsDraft({ ...settingsDraft, tunMtu: v })}
                  options={[
                    { value: 9000, label: t('settings.mtu9000') },
                    { value: 1500, label: t('settings.mtu1500') },
                    { value: 1400, label: t('settings.mtu1400') },
                  ]}
                />
              </div>
              <div>
                <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                  {t('settings.logLimit')}
                </div>
                <Select
                  className="w-full font-mono"
                  value={settingsDraft.logRetention}
                  onChange={(v) => setSettingsDraft({ ...settingsDraft, logRetention: v })}
                  options={[
                    { value: 1000, label: t('settings.log1000') },
                    { value: 5000, label: t('settings.log5000') },
                    { value: 10000, label: t('settings.log10000') },
                  ]}
                />
                <div className="text-[11px] mt-1" style={{ color: token.colorTextTertiary }}>
                  {t('settings.logLimitHint')}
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
                  {t('settings.latencySection')}
                </div>
                <div className="mt-0.5" style={{ color: token.colorTextSecondary }}>
                  {t('settings.latencyDesc')}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span style={{ color: token.colorTextSecondary }}>{t('settings.timeoutLabel')}</span>
                <InputNumber
                  min={1}
                  max={60}
                  className="font-mono"
                  style={{ width: 92 }}
                  suffix={t('settings.secondsUnit')}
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

            {(() => {
              const urlList = DEFAULT_SETTINGS.latencyTestUrls;
              const currentUrl =
                settingsDraft.latencyTestUrl && urlList.includes(settingsDraft.latencyTestUrl)
                  ? settingsDraft.latencyTestUrl
                  : urlList[0];
              const proxyOptions = [
                { value: 'DIRECT', label: t('settings.directNoProxy') },
                ...(proxyGraphs.length > 0
                  ? [
                      {
                        label: t('subnav.groups'),
                        options: proxyGraphs.map((g) => ({
                          value: g.id,
                          label: `${g.name} (${g.kind === 'chain' ? 'Chain' : 'LB'})`,
                        })),
                      },
                    ]
                  : []),
                ...(proxies.length > 0
                  ? [
                      {
                        label: t('subnav.nodes'),
                        options: proxies.map((p) => ({
                          value: p.id,
                          label: `${p.name} (${p.protocol})`,
                        })),
                      },
                    ]
                  : []),
              ];
              return (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                        {t('settings.defaultTestUrl', { n: urlList.length })}
                      </div>
                      <Select
                        showSearch
                        className="w-full font-mono"
                        value={currentUrl}
                        onChange={(v) => patchSettings({ latencyTestUrl: String(v) })}
                        options={urlList.map((u) => ({ value: u, label: u }))}
                      />
                    </div>
                    <div>
                      <div className="mb-1.5" style={{ color: token.colorTextSecondary }}>
                        {t('settings.testOutbound')}
                      </div>
                      <div className="flex gap-2">
                        <Select
                          showSearch
                          className="flex-1 min-w-0"
                          value={urlTestProxyId}
                          onChange={(v) => setUrlTestProxyId(String(v))}
                          options={proxyOptions}
                        />
                        <Button
                          loading={testingUrl}
                          onClick={() => handleTestLatencyUrl(currentUrl)}
                          className="shrink-0"
                        >
                          {testingUrl ? t('common.testingDots') : t('settings.testConnectivity')}
                        </Button>
                      </div>
                    </div>
                  </div>

                  {urlTestResult && (
                    <div
                      className={`rounded-[8px] border px-3 py-2 flex flex-wrap items-center justify-between gap-2 ${
                        urlTestResult.status === 'online' && urlTestResult.latency > 0
                          ? 'border-emerald-500/20 bg-emerald-500/[0.06]'
                          : 'border-rose-500/25 bg-rose-500/[0.06]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <Tag
                          color={urlTestResult.status === 'online' && urlTestResult.latency > 0 ? 'green' : 'red'}
                          style={{ margin: 0 }}
                        >
                          {urlTestResult.status === 'online' && urlTestResult.latency > 0 ? t('settings.connected') : t('common.failed')}
                        </Tag>
                        <span className="font-mono text-[11px] truncate" style={{ color: token.colorText }}>
                          {urlTestResult.url}
                        </span>
                        <span className="text-[11px] shrink-0" style={{ color: token.colorTextTertiary }}>
                          {t('settings.viaProxy', { proxy: urlTestResult.proxyLabel })}
                        </span>
                        {urlTestResult.error && (
                          <span className="font-mono text-[11px] break-all text-rose-600 dark:text-rose-400">
                            {urlTestResult.error}
                          </span>
                        )}
                      </div>
                      {urlTestResult.status === 'online' && urlTestResult.latency > 0 && (
                        <span
                          className={`font-mono tabular-nums font-semibold shrink-0 ${
                            urlTestResult.latency < 150
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : urlTestResult.latency < 500
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {urlTestResult.latency} ms
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-black/[0.05] dark:border-white/[0.06]">
            <span className="text-[11px]" style={{ color: token.colorTextTertiary }}>
              {t('settings.saveHint')}
            </span>
            <Button
              type="primary"
              onClick={() => {
                void Promise.resolve(onSaveSettings(settingsDraft)).catch(() => {});
              }}
              className="shrink-0 self-end sm:self-auto"
            >
              {t('settings.saveBtn')}
            </Button>
          </div>
        </div>
      </section>

      {/* Updates */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--foreground)]">
            <ArrowUpCircle className="w-4 h-4" style={{ color: settingsDraft.primaryColor }} />
            {t('settings.sectionUpdate')}
          </span>
          {updateInfo?.hasUpdate ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              {t('settings.updateAvailableTitle', { version: updateInfo.latestVersion })}
            </span>
          ) : updateInfo ? (
            <span className="text-[11px]" style={{ color: token.colorTextTertiary }}>
              {t('settings.updateUpToDate')}
            </span>
          ) : null}
        </div>
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 sm:p-5 flex flex-col gap-3 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-medium flex items-center gap-2">
                <span>{t('settings.currentVersion')}</span>
                <Tag style={{ margin: 0 }}>v{runtimeInfo.version}</Tag>
              </div>
              <div className="opacity-60 mt-0.5">{t('settings.checkUpdateDesc')}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {updateInfo?.hasUpdate && (
                <Button
                  size="small"
                  icon={<ExternalLink className="w-3.5 h-3.5" />}
                  onClick={() => void openExternalUrl(updateInfo.releaseUrl)}
                >
                  {t('settings.openReleaseBtn')}
                </Button>
              )}
              <Button
                type="primary"
                size="small"
                icon={<RefreshCw className={`w-3.5 h-3.5 ${updateChecking ? 'animate-spin' : ''}`} />}
                loading={updateChecking}
                onClick={() => void handleCheckForUpdates()}
              >
                {updateChecking ? t('settings.checkingUpdate') : t('settings.checkUpdateBtn')}
              </Button>
            </div>
          </div>
          {updateError && (
            <Alert
              type="error"
              showIcon
              message={t('settings.updateCheckFailed', { error: updateError })}
            />
          )}
        </div>
      </section>
    </div>
  );
};

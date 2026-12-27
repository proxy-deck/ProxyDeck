import type { AppSettings, DNSConfig, RuntimeInfo } from '../types';
import { DEFAULT_FLAG_FONT_ID } from './flagFonts';

export const THEME_MODE_STORAGE_KEY = 'proxydeck:themeMode';
export const LANGUAGE_STORAGE_KEY = 'proxydeck:language';

function readCachedLanguage(): AppSettings['language'] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LANGUAGE_STORAGE_KEY) : null;
    if (
      raw === 'system' ||
      raw === 'zh-CN' ||
      raw === 'en' ||
      raw === 'ja' ||
      raw === 'ko' ||
      raw === 'fr' ||
      raw === 'ru'
    ) {
      return raw;
    }
  } catch {
    // Ignore storage access errors.
  }
  return 'system';
}

function readCachedThemeMode(): AppSettings['themeMode'] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_MODE_STORAGE_KEY) : null;
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    // Ignore storage access errors.
  }
  return 'light';
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: readCachedLanguage(),
  themeMode: readCachedThemeMode(),
  primaryColor: '#1677ff',
  windowPlatform: 'auto',
  flagFont: DEFAULT_FLAG_FONT_ID,
  autoStart: false,
  autoStartTun: false,
  startMinimized: false,
  showTaskbarSpeed: true,
  closeAction: 'tray',
  tunName: 'utun',
  tunMtu: 9000,
  logRetention: 10000,
  latencyTestUrl: 'http://cp.cloudflare.com/generate_204',
  latencyTestUrls: [
    'http://cp.cloudflare.com/generate_204',
    'http://www.gstatic.com/generate_204',
    'http://www.google.com/generate_204',
    'http://connectivitycheck.gstatic.com/generate_204',
    'http://clients3.google.com/generate_204',
    'https://www.google-analytics.com/generate_204',
    'http://connectivitycheck.android.com/generate_204',
    'http://edge.microsoft.com/captiveportal/generate_204',
    'https://captive.v2ex.co/generate_204',
    'http://connect.rom.miui.com/generate_204',
    'http://www.qualcomm.cn/generate_204',
    'http://connectivitycheck.platform.hicloud.com/generate_204',
    'http://wifi.vivo.com.cn/generate_204',
    'http://captive.apple.com/hotspot-detect.html',
    'http://www.apple.com/library/test/success.html',
    'http://www.msftconnecttest.com/connecttest.txt',
    'http://detectportal.firefox.com/success.txt',
    'https://www.cloudflare.com/cdn-cgi/trace',
  ],
  latencyTestTimeoutSec: 5,
};

export const DEFAULT_DNS: DNSConfig = {
  mode: 'fake-ip',
  fakeIpCidr: '198.18.0.1/16',
  fakeIpPoolSize: 65535,
  dohProxyId: 'DIRECT',
  selectedDohId: 'doh1',
  dohServers: [
    { id: 'doh1', name: 'Google DNS', url: 'https://dns.google/dns-query' },
    { id: 'doh2', name: 'Cloudflare', url: 'https://cloudflare-dns.com/dns-query' },
    { id: 'doh3', name: 'AliDNS (阿里)', url: 'https://dns.alidns.com/dns-query' },
    { id: 'doh4', name: 'DNSPod (腾讯)', url: 'https://doh.pub/dns-query' },
  ],
  cacheDefaultTtl: 300,
  cacheMinTtl: 60,
  cacheMaxTtl: 3600,
};

export const DEFAULT_RUNTIME: RuntimeInfo = {
  os: 'darwin',
  isElevated: false,
  tunRunning: false,
  version: '1.0.0',
};

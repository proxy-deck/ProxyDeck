import React, { useMemo, useState } from 'react';
import { Drawer, Empty, Input, Select, Tabs, Tag, useThemeToken } from '../components/ui';
import { Search } from 'lucide-react';
import type { Subscription } from '../types';
import { useI18n } from '../i18n';

interface SubscriptionPolicyDrawerProps {
  subscription: Subscription | null;
  onClose: () => void;
  onSelectGroupMember: (subId: string, groupName: string, member: string) => Promise<void>;
}

const GROUP_TYPE_COLORS: Record<string, string> = {
  select: 'blue',
  'url-test': 'green',
  fallback: 'orange',
  'load-balance': 'cyan',
  relay: 'purple',
};

export const SubscriptionPolicyDrawer: React.FC<SubscriptionPolicyDrawerProps> = ({
  subscription,
  onClose,
  onSelectGroupMember,
}) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  const [ruleSearch, setRuleSearch] = useState('');
  const [switchingGroup, setSwitchingGroup] = useState<string | null>(null);

  const groups = subscription?.proxyGroups || [];
  const rules = subscription?.rules || [];

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter((r) => r.toLowerCase().includes(q));
  }, [rules, ruleSearch]);

  const handleSelect = async (groupName: string, member: string) => {
    if (!subscription) return;
    setSwitchingGroup(groupName);
    try {
      await onSelectGroupMember(subscription.id, groupName, member);
    } finally {
      setSwitchingGroup(null);
    }
  };

  return (
    <Drawer
      open={subscription !== null}
      title={subscription ? t('subPolicy.title', { name: subscription.name }) : t('subPolicy.titleFallback')}
      size={600}
      onClose={onClose}
      destroyOnHidden
    >
      {subscription && (
        <Tabs
          defaultActiveKey="groups"
          items={[
            {
              key: 'groups',
              label: t('subPolicy.groupsTab', { n: groups.length }),
              children:
                groups.length === 0 ? (
                  <Empty description={t('subPolicy.emptyGroups')} />
                ) : (
                  <div className="space-y-3">
                    {groups.map((g) => {
                      const isSelect = g.type.toLowerCase() === 'select';
                      const currentVal = g.selected || g.proxies[0] || '';
                      return (
                        <div
                          key={g.name}
                          className="rounded-[8px] border p-3 space-y-2"
                          style={{
                            borderColor: token.colorBorderSecondary,
                            backgroundColor: token.colorFillQuaternary,
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-medium text-sm truncate">{g.name}</span>
                              <Tag color={GROUP_TYPE_COLORS[g.type.toLowerCase()] || 'default'} style={{ margin: 0 }}>
                                {g.type}
                              </Tag>
                            </div>
                            <span className="text-xs opacity-60 tabular-nums shrink-0">
                              {t('subPolicy.itemCount', { n: g.proxies.length })}
                            </span>
                          </div>
                          {isSelect ? (
                            <Select
                              className="w-full"
                              showSearch
                              value={currentVal}
                              loading={switchingGroup === g.name}
                              onChange={(val) => handleSelect(g.name, val)}
                              options={g.proxies.map((m) => ({ value: m, label: m }))}
                            />
                          ) : (
                            <div className="text-xs opacity-70 break-words font-mono leading-relaxed">
                              {g.proxies.slice(0, 10).join(' · ')}
                              {g.proxies.length > 10 ? t('subPolicy.moreItems', { n: g.proxies.length }) : ''}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ),
            },
            {
              key: 'rules',
              label: t('subPolicy.rulesTab', { n: rules.length }),
              children:
                rules.length === 0 ? (
                  <Empty description={t('subPolicy.emptyRules')} />
                ) : (
                  <div className="space-y-3">
                    <Input
                      prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                      placeholder={t('subPolicy.searchPlaceholder')}
                      value={ruleSearch}
                      onChange={(e) => setRuleSearch(e.target.value)}
                      allowClear
                    />
                    <div className="text-xs opacity-60">
                      {t('subPolicy.matchedPreview', { n: filteredRules.length })}
                    </div>
                    <div
                      className="rounded-[8px] border divide-y max-h-[60vh] overflow-y-auto font-mono text-xs"
                      style={{ borderColor: token.colorBorderSecondary }}
                    >
                      {filteredRules.slice(0, 300).map((rule, idx) => (
                        <div
                          key={`${idx}-${rule}`}
                          className="px-3 py-1.5 break-all select-text"
                          style={{ borderColor: token.colorBorderSecondary }}
                        >
                          <span className="opacity-40 mr-2 tabular-nums">#{idx + 1}</span>
                          {rule}
                        </div>
                      ))}
                    </div>
                  </div>
                ),
            },
          ]}
        />
      )}
    </Drawer>
  );
};

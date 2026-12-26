package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"time"

	"proxydeck/internal/daemon"
	"proxydeck/internal/model"
	"proxydeck/internal/subscription"
)

func proxyMatchKey(p model.ProxyNode) string {
	return fmt.Sprintf("%s\x00%s\x00%s\x00%d", strings.ToUpper(p.Protocol), p.Name, p.Host, p.Port)
}

func mergePreservedLatencies(existing []model.ProxyNode, incoming []model.ProxyNode) []model.ProxyNode {
	type cachedState struct {
		latency      int
		status       string
		lastTestedAt int64
		lastError    string
	}
	byID := make(map[string]cachedState, len(existing))
	byKey := make(map[string]cachedState, len(existing))
	for _, p := range existing {
		if p.Latency == 0 {
			continue
		}
		st := cachedState{latency: p.Latency, status: p.Status, lastTestedAt: p.LastTestedAt, lastError: p.LastError}
		if p.ID != "" {
			byID[p.ID] = st
		}
		byKey[proxyMatchKey(p)] = st
	}
	merged := make([]model.ProxyNode, len(incoming))
	copy(merged, incoming)
	for i := range merged {
		if merged[i].Latency != 0 {
			continue
		}
		if st, ok := byID[merged[i].ID]; ok {
			merged[i].Latency = st.latency
			if st.status != "" {
				merged[i].Status = st.status
			}
			if st.lastTestedAt > 0 {
				merged[i].LastTestedAt = st.lastTestedAt
			}
			if st.lastError != "" {
				merged[i].LastError = st.lastError
			}
			continue
		}
		if st, ok := byKey[proxyMatchKey(merged[i])]; ok {
			merged[i].Latency = st.latency
			if st.status != "" {
				merged[i].Status = st.status
			}
			if st.lastTestedAt > 0 {
				merged[i].LastTestedAt = st.lastTestedAt
			}
			if st.lastError != "" {
				merged[i].LastError = st.lastError
			}
		}
	}
	return merged
}

func normalizeSubscriptionProxyID(raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if strings.EqualFold(id, "REJECT") {
		return "", errors.New("订阅更新代理不能设置为 REJECT")
	}
	if id == "" || strings.EqualFold(id, "DIRECT") {
		return "", nil
	}
	return id, nil
}

func (s *ProxyService) fetchSubscription(ctx context.Context, subURL, subID, subName, proxyID string) (*subscription.FetchResult, error) {
	proxyID, err := normalizeSubscriptionProxyID(proxyID)
	if err != nil {
		return nil, err
	}
	if s.helper != nil {
		pctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		ping, pingErr := s.helper.Ping(pctx)
		cancel()
		if pingErr == nil && ping.OK {
			if proxyID != "" {
				if ping.Version != "" && ping.Version != daemon.HelperVersion {
					return nil, errors.New("后台守护服务版本过旧，不支持通过代理更新订阅，请前往「应用设置」重新安装 / 更新后台服务")
				}
				if s.onChange != nil {
					s.onChange()
				}
			}
			res, err := s.helper.FetchSubscription(ctx, subURL, subID, subName, proxyID, model.DefaultHTTPTimeout)
			if err != nil {
				return nil, err
			}
			nodes := res.Nodes
			if nodes == nil {
				nodes = []model.ProxyNode{}
			}
			fetchedAt := time.Unix(res.FetchedAt, 0)
			if res.FetchedAt == 0 {
				fetchedAt = time.Now()
			}
			return &subscription.FetchResult{
				Nodes:         nodes,
				ProxyGroups:   res.ProxyGroups,
				Rules:         res.Rules,
				RuleProviders: res.RuleProviders,
				SubRules:      res.SubRules,
				UserInfo: subscription.UserInfo{
					UsedGB:     res.UsedGB,
					TotalGB:    res.TotalGB,
					ExpireDate: res.ExpireDate,
				},
				ProfileName: res.ProfileName,
				Fetched:     fetchedAt,
			}, nil
		}
	}
	dial, err := s.registry.ResolveOutboundDialer(proxyID)
	if err != nil {
		return nil, err
	}
	return s.subs.FetchWithDialer(ctx, subURL, subID, subName, model.DefaultHTTPTimeout, dial)
}

func (s *ProxyService) ListSubscriptions() []model.Subscription {
	return s.store.Get().Subscriptions
}

func (s *ProxyService) AddSubscription(req model.AddSubscriptionRequest) (model.Subscription, error) {
	name := strings.TrimSpace(req.Name)
	urlStr := strings.TrimSpace(req.URL)
	if urlStr == "" {
		return model.Subscription{}, errors.New("订阅 URL 不能为空")
	}
	if req.IntervalHours <= 0 {
		req.IntervalHours = 12
	}
	proxyID, err := normalizeSubscriptionProxyID(req.ProxyID)
	if err != nil {
		return model.Subscription{}, err
	}
	subID := fmt.Sprintf("sub-%d", time.Now().UnixNano())
	fetched, err := s.fetchSubscription(context.Background(), urlStr, subID, name, proxyID)
	if err != nil {
		slog.Error("add subscription fetch failed", "sub_id", subID, "name", name, "error", err)
		return model.Subscription{}, err
	}
	existingSubs := s.store.Get().Subscriptions
	if name == "" {
		name = autoSubscriptionName(fetched.ProfileName, urlStr, existingSubs)
	} else {
		name = uniqueSubscriptionName(name, existingSubs, "")
	}
	// Nodes parsed during fetch carry the source label; apply the resolved name now.
	for i := range fetched.Nodes {
		fetched.Nodes[i].Source = name
	}
	sub := model.Subscription{
		ID:            subID,
		Name:          name,
		URL:           urlStr,
		NodeCount:     len(fetched.Nodes),
		UsedGB:        fetched.UserInfo.UsedGB,
		TotalGB:       fetched.UserInfo.TotalGB,
		ExpireDate:    fetched.UserInfo.ExpireDate,
		LastUpdated:   fetched.Fetched.Format("2006-01-02 15:04:05"),
		AutoUpdate:    req.AutoUpdate,
		IntervalHours: req.IntervalHours,
		ProxyID:       proxyID,
		ProxyGroups:   fetched.ProxyGroups,
		Rules:         fetched.Rules,
		RuleProviders: fetched.RuleProviders,
		SubRules:      fetched.SubRules,
	}
	err = s.store.Update(func(cfg *model.Config) error {
		cfg.Subscriptions = append([]model.Subscription{sub}, cfg.Subscriptions...)
		cfg.Proxies = append(cfg.Proxies, fetched.Nodes...)
		return nil
	})
	if err != nil {
		slog.Error("add subscription save failed", "sub_id", subID, "name", name, "error", err)
		return sub, err
	}
	slog.Info("subscription added", "sub_id", subID, "name", name, "nodes", sub.NodeCount)
	_ = s.RebuildRegistry()
	return sub, nil
}

// autoSubscriptionName resolves the subscription name when the user leaves it
// blank: prefer the name advertised by the subscription response, then the URL
// host, and finally a generic label. Existing names get a numeric suffix (1, 2, 3...).
func autoSubscriptionName(profileName, rawURL string, existing []model.Subscription) string {
	base := strings.TrimSpace(profileName)
	if base == "" {
		if u, err := url.Parse(rawURL); err == nil {
			base = strings.TrimSpace(u.Hostname())
		}
	}
	if base == "" {
		base = "未命名订阅"
	}
	return uniqueSubscriptionName(base, existing, "")
}

// uniqueSubscriptionName returns base when unused, otherwise appends " 1", " 2", " 3"...
// skipping excludeID when checking collisions (used for renames).
func uniqueSubscriptionName(base string, existing []model.Subscription, excludeID string) string {
	base = strings.TrimSpace(base)
	if base == "" {
		base = "未命名订阅"
	}
	isTaken := func(candidate string) bool {
		for _, sub := range existing {
			if excludeID != "" && sub.ID == excludeID {
				continue
			}
			if sub.Name == candidate {
				return true
			}
		}
		return false
	}
	if !isTaken(base) {
		return base
	}
	for i := 1; ; i++ {
		candidate := fmt.Sprintf("%s %d", base, i)
		if !isTaken(candidate) {
			return candidate
		}
	}
}

func (s *ProxyService) SyncSubscription(id string) (model.Subscription, error) {
	var target *model.Subscription
	for _, sub := range s.store.Get().Subscriptions {
		if sub.ID == id {
			cp := sub
			target = &cp
			break
		}
	}
	if target == nil {
		slog.Warn("sync subscription not found", "sub_id", id)
		return model.Subscription{}, errors.New("未找到对应订阅源")
	}
	fetched, err := s.fetchSubscription(context.Background(), target.URL, target.ID, target.Name, target.ProxyID)
	if err != nil {
		slog.Error("sync subscription failed", "sub_id", id, "name", target.Name, "error", err)
		return *target, err
	}
	updated := *target
	updated.NodeCount = len(fetched.Nodes)
	if fetched.UserInfo.TotalGB > 0 || fetched.UserInfo.UsedGB > 0 {
		updated.UsedGB = fetched.UserInfo.UsedGB
		updated.TotalGB = fetched.UserInfo.TotalGB
	}
	if fetched.UserInfo.ExpireDate != "" {
		updated.ExpireDate = fetched.UserInfo.ExpireDate
	}
	updated.LastUpdated = fetched.Fetched.Format("2006-01-02 15:04:05")
	updated.ProxyGroups = mergePreservedGroupSelections(target.ProxyGroups, fetched.ProxyGroups)
	updated.Rules = fetched.Rules
	updated.RuleProviders = fetched.RuleProviders
	updated.SubRules = fetched.SubRules

	err = s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Subscriptions {
			if cfg.Subscriptions[i].ID == id {
				cfg.Subscriptions[i] = updated
				break
			}
		}
		var prevSubSnapshot []model.ProxyNode
		kept := make([]model.ProxyNode, 0, len(cfg.Proxies))
		for _, p := range cfg.Proxies {
			if p.SubscriptionID != id {
				kept = append(kept, p)
			} else {
				prevSubSnapshot = append(prevSubSnapshot, p)
			}
		}
		// Keep runtime latency purely in memory (proxy.Registry), never in persisted config.
		s.registry.ApplyNodeLatencies(prevSubSnapshot)
		mergedForRuntime := mergePreservedLatencies(prevSubSnapshot, fetched.Nodes)
		for _, m := range mergedForRuntime {
			if m.Latency != 0 {
				s.registry.SetNodeLatency(m.ID, m.Latency, m.LastError, m.LastTestedAt)
			}
		}
		cleanNodes := make([]model.ProxyNode, len(fetched.Nodes))
		copy(cleanNodes, fetched.Nodes)
		for i := range cleanNodes {
			cleanNodes[i].Latency = 0
			cleanNodes[i].LastTestedAt = 0
			cleanNodes[i].LastError = ""
			cleanNodes[i].Status = "unknown"
		}
		cfg.Proxies = append(kept, cleanNodes...)
		return nil
	})
	if err != nil {
		slog.Error("sync subscription save failed", "sub_id", id, "name", target.Name, "error", err)
		return updated, err
	}
	slog.Info("subscription synced", "sub_id", id, "name", target.Name, "nodes", updated.NodeCount)
	_ = s.RebuildRegistry()
	return updated, nil
}

func (s *ProxyService) UpdateSubscription(sub model.Subscription) (model.Subscription, error) {
	id := strings.TrimSpace(sub.ID)
	if id == "" {
		return model.Subscription{}, errors.New("订阅 ID 不能为空")
	}
	var existing model.Subscription
	found := false
	for _, cur := range s.store.Get().Subscriptions {
		if cur.ID == id {
			existing = cur
			found = true
			break
		}
	}
	if !found {
		return model.Subscription{}, errors.New("未找到对应订阅源")
	}
	name := strings.TrimSpace(sub.Name)
	if name == "" {
		name = existing.Name
	} else {
		name = uniqueSubscriptionName(name, s.store.Get().Subscriptions, id)
	}
	urlStr := strings.TrimSpace(sub.URL)
	if urlStr == "" {
		return model.Subscription{}, errors.New("订阅 URL 不能为空")
	}
	interval := sub.IntervalHours
	if interval <= 0 {
		interval = existing.IntervalHours
	}
	if interval <= 0 {
		interval = 12
	}
	proxyID, err := normalizeSubscriptionProxyID(sub.ProxyID)
	if err != nil {
		return model.Subscription{}, err
	}
	nameChanged := name != existing.Name
	urlChanged := urlStr != existing.URL

	updated := existing
	updated.Name = name
	updated.URL = urlStr
	updated.AutoUpdate = sub.AutoUpdate
	updated.IntervalHours = interval
	updated.ProxyID = proxyID

	err = s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Subscriptions {
			if cfg.Subscriptions[i].ID != id {
				continue
			}
			cfg.Subscriptions[i] = updated
			if nameChanged {
				for j := range cfg.Proxies {
					p := &cfg.Proxies[j]
					if p.SubscriptionID == id {
						p.Source = name
					}
				}
			}
			return nil
		}
		return errors.New("未找到对应订阅源")
	})
	if err != nil {
		slog.Error("update subscription save failed", "sub_id", id, "error", err)
		return model.Subscription{}, err
	}

	if urlChanged {
		synced, syncErr := s.SyncSubscription(id)
		if syncErr != nil {
			// Roll back the saved subscription so an unreachable URL cannot replace a working source.
			_ = s.store.Update(func(cfg *model.Config) error {
				for i := range cfg.Subscriptions {
					if cfg.Subscriptions[i].ID != id {
						continue
					}
					cfg.Subscriptions[i] = existing
					if nameChanged {
						for j := range cfg.Proxies {
							p := &cfg.Proxies[j]
							if p.SubscriptionID == id {
								p.Source = existing.Name
							}
						}
					}
					return nil
				}
				return nil
			})
			_ = s.RebuildRegistry()
			return existing, syncErr
		}
		slog.Info("subscription updated", "sub_id", id, "name", synced.Name, "url_changed", true)
		return synced, nil
	}

	slog.Info("subscription updated", "sub_id", id, "name", updated.Name)
	_ = s.RebuildRegistry()
	return updated, nil
}

func mergePreservedGroupSelections(existing, incoming []model.SubscriptionProxyGroup) []model.SubscriptionProxyGroup {
	if len(incoming) == 0 {
		return nil
	}
	prevSelected := make(map[string]string, len(existing))
	for _, g := range existing {
		if g.Selected != "" {
			prevSelected[g.Name] = g.Selected
		}
	}
	out := make([]model.SubscriptionProxyGroup, len(incoming))
	copy(out, incoming)
	for i := range out {
		sel, ok := prevSelected[out[i].Name]
		if !ok || sel == "" {
			continue
		}
		for _, member := range out[i].Proxies {
			if member == sel {
				out[i].Selected = sel
				break
			}
		}
	}
	return out
}

// SelectSubscriptionGroupMember switches the active member of a Clash select proxy-group inside a subscription.
func (s *ProxyService) SelectSubscriptionGroupMember(subID, groupName, member string) error {
	subID = strings.TrimSpace(subID)
	groupName = strings.TrimSpace(groupName)
	member = strings.TrimSpace(member)
	if subID == "" || groupName == "" || member == "" {
		return errors.New("订阅、代理组和目标成员不能为空")
	}
	err := s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Subscriptions {
			if cfg.Subscriptions[i].ID != subID {
				continue
			}
			for j := range cfg.Subscriptions[i].ProxyGroups {
				if cfg.Subscriptions[i].ProxyGroups[j].Name == groupName {
					cfg.Subscriptions[i].ProxyGroups[j].Selected = member
					return nil
				}
			}
			return errors.New("未找到对应订阅代理组")
		}
		return errors.New("未找到对应订阅源")
	})
	if err != nil {
		return err
	}
	s.registry.SetSubscriptionGroupSelection(subID, groupName, member)
	if s.onChange != nil {
		s.onChange()
	}
	return nil
}

func (s *ProxyService) DeleteSubscription(id string) error {
	err := s.store.Update(func(cfg *model.Config) error {
		var nextSubs []model.Subscription
		nextSubs = make([]model.Subscription, 0, len(cfg.Subscriptions))
		for _, sub := range cfg.Subscriptions {
			if sub.ID == id {
				continue
			}
			nextSubs = append(nextSubs, sub)
		}
		cfg.Subscriptions = nextSubs

		nextProxies := make([]model.ProxyNode, 0, len(cfg.Proxies))
		for _, p := range cfg.Proxies {
			if p.SubscriptionID == id {
				continue
			}
			nextProxies = append(nextProxies, p)
		}
		cfg.Proxies = nextProxies
		return nil
	})
	if err != nil {
		slog.Error("delete subscription failed", "sub_id", id, "error", err)
		return err
	}
	if patchErr := s.store.DeleteRulePatch(id); patchErr != nil {
		slog.Warn("delete subscription rule patch failed", "sub_id", id, "error", patchErr)
	}
	slog.Info("subscription deleted", "sub_id", id)
	_ = s.RebuildRegistry()
	return nil
}

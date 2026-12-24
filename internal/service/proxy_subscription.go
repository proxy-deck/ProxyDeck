package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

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

func (s *ProxyService) fetchSubscription(ctx context.Context, subURL, subID, subName string) (*subscription.FetchResult, error) {
	if s.helper != nil && s.helper.IsRunning() {
		res, err := s.helper.FetchSubscription(ctx, subURL, subID, subName, model.DefaultHTTPTimeout)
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
			Fetched: fetchedAt,
		}, nil
	}
	return s.subs.Fetch(ctx, subURL, subID, subName)
}

func (s *ProxyService) ListSubscriptions() []model.Subscription {
	return s.store.Get().Subscriptions
}

func (s *ProxyService) AddSubscription(req model.AddSubscriptionRequest) (model.Subscription, error) {
	name := strings.TrimSpace(req.Name)
	urlStr := strings.TrimSpace(req.URL)
	if name == "" || urlStr == "" {
		return model.Subscription{}, errors.New("订阅名称与 URL 不能为空")
	}
	if req.IntervalHours <= 0 {
		req.IntervalHours = 12
	}
	subID := fmt.Sprintf("sub-%d", time.Now().UnixNano())
	fetched, err := s.fetchSubscription(context.Background(), urlStr, subID, name)
	if err != nil {
		slog.Error("add subscription fetch failed", "sub_id", subID, "name", name, "error", err)
		return model.Subscription{}, err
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
	fetched, err := s.fetchSubscription(context.Background(), target.URL, target.ID, target.Name)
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
		kept := make([]model.ProxyNode, 0, len(cfg.Proxies))
		prevSub := make([]model.ProxyNode, 0)
		for _, p := range cfg.Proxies {
			if p.SubscriptionID != id && p.Source != target.Name {
				kept = append(kept, p)
			} else {
				prevSub = append(prevSub, p)
			}
		}
		cfg.Proxies = append(kept, mergePreservedLatencies(prevSub, fetched.Nodes)...)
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
	err := s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Subscriptions {
			if cfg.Subscriptions[i].ID == sub.ID {
				cfg.Subscriptions[i] = sub
				return nil
			}
		}
		return errors.New("未找到对应订阅源")
	})
	return sub, err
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
		var removedName string
		nextSubs := make([]model.Subscription, 0, len(cfg.Subscriptions))
		for _, sub := range cfg.Subscriptions {
			if sub.ID == id {
				removedName = sub.Name
				continue
			}
			nextSubs = append(nextSubs, sub)
		}
		cfg.Subscriptions = nextSubs

		nextProxies := make([]model.ProxyNode, 0, len(cfg.Proxies))
		for _, p := range cfg.Proxies {
			if p.SubscriptionID == id || (removedName != "" && p.Source == removedName) {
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
	slog.Info("subscription deleted", "sub_id", id)
	_ = s.RebuildRegistry()
	return nil
}

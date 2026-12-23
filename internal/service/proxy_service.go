package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/daemon"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/subscription"
)

// ProxyService manages manual proxy nodes, Clash subscriptions, proxy groups, and latency tests.
type ProxyService struct {
	store    *config.Store
	registry *proxy.Registry
	subs     *subscription.Manager
	helper   *daemon.Client
	onChange func()
	emit     func(name string, data any)
}

func NewProxyService(store *config.Store, reg *proxy.Registry, subMgr *subscription.Manager) *ProxyService {
	return &ProxyService{
		store:    store,
		registry: reg,
		subs:     subMgr,
	}
}

func (s *ProxyService) SetOnChange(fn func()) {
	s.onChange = fn
}

// SetHelper wires the privileged helper client so latency tests can run through
// its TUN-safe outbound path when TUN is managed by the helper.
func (s *ProxyService) SetHelper(helper *daemon.Client) {
	s.helper = helper
}

// SetEventEmitter wires the frontend event emitter used for live latency progress.
func (s *ProxyService) SetEventEmitter(emit func(name string, data any)) {
	s.emit = emit
}

func (s *ProxyService) emitLatencyResult(res model.LatencyResult) {
	if s.emit != nil {
		s.emit("proxy:latency", res)
	}
}

func timeoutLatencyResult(id string, err error) model.LatencyResult {
	errText := "latency test failed"
	if err != nil {
		errText = err.Error()
	}
	return model.LatencyResult{ID: id, Latency: -1, Status: "timeout", Error: errText}
}

func (s *ProxyService) testOneLatency(id string, useHelper bool) model.LatencyResult {
	timeout := model.DefaultHTTPTimeout
	if useHelper {
		ctx, cancel := context.WithTimeout(context.Background(), timeout+5*time.Second)
		defer cancel()
		results, err := s.helper.TestProxyLatency(ctx, []string{id}, 1, timeout)
		if err != nil || len(results) != 1 {
			return timeoutLatencyResult(id, err)
		}
		if results[0].Latency > 0 {
			s.registry.SetLatency(id, results[0].Latency)
		}
		return results[0]
	}
	results := proxy.TestBatchWithTimeout(context.Background(), s.registry, []string{id}, 1, "", timeout)
	if len(results) != 1 {
		return timeoutLatencyResult(id, nil)
	}
	return results[0]
}

// runLatencyBatch tests each node independently so completed nodes can be
// pushed to the UI immediately instead of waiting for the whole batch.
func (s *ProxyService) runLatencyBatch(ids []string, concurrency int) []model.LatencyResult {
	if len(ids) == 0 {
		return []model.LatencyResult{}
	}
	useHelper := s.helper != nil && s.helper.IsRunning()
	if useHelper && s.onChange != nil {
		// Sync the latest nodes/groups once before starting the worker pool.
		s.onChange()
	}
	if concurrency <= 0 {
		concurrency = 8
	}
	if concurrency > len(ids) {
		concurrency = len(ids)
	}
	results := make([]model.LatencyResult, len(ids))
	jobs := make(chan int, len(ids))
	for i := range ids {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	for w := 0; w < concurrency; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				id := ids[idx]
				res := s.testOneLatency(id, useHelper)
				results[idx] = res
				s.emitLatencyResult(res)
			}
		}()
	}
	wg.Wait()
	return results
}

func (s *ProxyService) RebuildRegistry() error {
	cfg := s.store.Get()
	err := s.registry.Rebuild(cfg.Proxies, cfg.ProxyGroups, cfg.Subscriptions)
	if s.onChange != nil {
		s.onChange()
	}
	return err
}

func (s *ProxyService) ResolveTargetLabel(targetID string) string {
	switch {
	case targetID == "DIRECT":
		return "DIRECT · 直连"
	case targetID == "REJECT":
		return "REJECT · 阻断"
	case strings.HasPrefix(targetID, "sub-group:"):
		subID := strings.TrimPrefix(targetID, "sub-group:")
		for _, sub := range s.store.Get().Subscriptions {
			if sub.ID == subID {
				return "订阅 · " + sub.Name
			}
		}
		return "订阅规则组"
	}
	cfg := s.store.Get()
	for _, g := range cfg.ProxyGroups {
		if g.ID == targetID {
			if g.Mode == "chain" {
				return g.Name + " (Chain)"
			}
			return g.Name + " (LB)"
		}
	}
	for _, p := range cfg.Proxies {
		if p.ID == targetID {
			return p.Name
		}
	}
	return targetID
}

func (s *ProxyService) ListProxies() []model.ProxyNode {
	return s.store.Get().Proxies
}

func (s *ProxyService) SaveProxy(node model.ProxyNode) (model.ProxyNode, error) {
	if strings.TrimSpace(node.Name) == "" || strings.TrimSpace(node.Host) == "" {
		return node, errors.New("节点名称与服务器地址不能为空")
	}
	if node.Port <= 0 || node.Port > 65535 {
		node.Port = 1080
	}
	if node.Protocol == "" {
		node.Protocol = "SOCKS5"
	}
	if node.Source == "" {
		node.Source = "手动添加"
	}
	if node.Status == "" {
		node.Status = "unknown"
	}
	isNew := node.ID == ""
	if isNew {
		node.ID = fmt.Sprintf("proxy-%d", time.Now().UnixNano())
	}

	err := s.store.Update(func(cfg *model.Config) error {
		if isNew {
			cfg.Proxies = append([]model.ProxyNode{node}, cfg.Proxies...)
			return nil
		}
		for i, p := range cfg.Proxies {
			if p.ID == node.ID {
				// Preserve source/latency if not provided
				if node.SubscriptionID == "" {
					node.SubscriptionID = p.SubscriptionID
				}
				if node.Latency == 0 {
					node.Latency = p.Latency
				}
				cfg.Proxies[i] = node
				return nil
			}
		}
		cfg.Proxies = append([]model.ProxyNode{node}, cfg.Proxies...)
		return nil
	})
	if err != nil {
		return node, err
	}
	_ = s.RebuildRegistry()
	return node, nil
}

func (s *ProxyService) DeleteProxy(id string) error {
	err := s.store.Update(func(cfg *model.Config) error {
		next := make([]model.ProxyNode, 0, len(cfg.Proxies))
		for _, p := range cfg.Proxies {
			if p.ID != id {
				next = append(next, p)
			}
		}
		cfg.Proxies = next
		// Clean up references in proxy groups.
		for i := range cfg.ProxyGroups {
			filtered := make([]string, 0, len(cfg.ProxyGroups[i].Members))
			for _, m := range cfg.ProxyGroups[i].Members {
				if m != id {
					filtered = append(filtered, m)
				}
			}
			cfg.ProxyGroups[i].Members = filtered
		}
		return nil
	})
	if err != nil {
		return err
	}
	_ = s.RebuildRegistry()
	return nil
}

func (s *ProxyService) TestLatency(id string) (model.LatencyResult, error) {
	results := s.runLatencyBatch([]string{id}, 1)
	if len(results) == 0 {
		return model.LatencyResult{ID: id, Latency: -1, Status: "timeout"}, errors.New("测速无结果")
	}
	s.persistLatencies(results)
	return results[0], nil
}

func (s *ProxyService) TestGroupLatency(source string) []model.LatencyResult {
	var ids []string
	for _, p := range s.store.Get().Proxies {
		if p.Source == source {
			ids = append(ids, p.ID)
		}
	}
	results := s.runLatencyBatch(ids, 16)
	s.persistLatencies(results)
	return results
}

func (s *ProxyService) TestAllLatency() []model.LatencyResult {
	proxies := s.store.Get().Proxies
	ids := make([]string, len(proxies))
	for i, p := range proxies {
		ids[i] = p.ID
	}
	results := s.runLatencyBatch(ids, 16)
	s.persistLatencies(results)
	return results
}

func (s *ProxyService) persistLatencies(results []model.LatencyResult) {
	byID := make(map[string]model.LatencyResult, len(results))
	for _, r := range results {
		byID[r.ID] = r
	}
	_ = s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Proxies {
			if r, ok := byID[cfg.Proxies[i].ID]; ok {
				cfg.Proxies[i].Latency = r.Latency
				cfg.Proxies[i].Status = r.Status
			}
		}
		return nil
	})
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
			Nodes: nodes,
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
	}
	if sub.TotalGB == 0 {
		sub.TotalGB = 0
	}
	err = s.store.Update(func(cfg *model.Config) error {
		cfg.Subscriptions = append([]model.Subscription{sub}, cfg.Subscriptions...)
		cfg.Proxies = append(cfg.Proxies, fetched.Nodes...)
		return nil
	})
	if err != nil {
		return sub, err
	}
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
		return model.Subscription{}, errors.New("未找到对应订阅源")
	}
	fetched, err := s.fetchSubscription(context.Background(), target.URL, target.ID, target.Name)
	if err != nil {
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

	err = s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Subscriptions {
			if cfg.Subscriptions[i].ID == id {
				cfg.Subscriptions[i] = updated
				break
			}
		}
		kept := make([]model.ProxyNode, 0, len(cfg.Proxies))
		for _, p := range cfg.Proxies {
			if p.SubscriptionID != id && p.Source != target.Name {
				kept = append(kept, p)
			}
		}
		cfg.Proxies = append(kept, fetched.Nodes...)
		return nil
	})
	if err != nil {
		return updated, err
	}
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
		return err
	}
	_ = s.RebuildRegistry()
	return nil
}

func (s *ProxyService) ListGroups() []model.ProxyGroup {
	return s.store.Get().ProxyGroups
}

func (s *ProxyService) SaveGroup(grp model.ProxyGroup) (model.ProxyGroup, error) {
	if strings.TrimSpace(grp.Name) == "" {
		return grp, errors.New("请填写代理组名称")
	}
	if len(grp.Members) < 2 {
		return grp, errors.New("代理组至少需要选择 2 个节点")
	}
	if grp.Mode != "chain" {
		grp.Mode = "load-balance"
	}
	if grp.Strategy == "" {
		grp.Strategy = "round-robin"
	}
	isNew := grp.ID == ""
	if isNew {
		grp.ID = fmt.Sprintf("grp-%d", time.Now().UnixNano())
	}
	err := s.store.Update(func(cfg *model.Config) error {
		if isNew {
			cfg.ProxyGroups = append([]model.ProxyGroup{grp}, cfg.ProxyGroups...)
			return nil
		}
		for i := range cfg.ProxyGroups {
			if cfg.ProxyGroups[i].ID == grp.ID {
				cfg.ProxyGroups[i] = grp
				return nil
			}
		}
		cfg.ProxyGroups = append([]model.ProxyGroup{grp}, cfg.ProxyGroups...)
		return nil
	})
	if err != nil {
		return grp, err
	}
	_ = s.RebuildRegistry()
	return grp, nil
}

func (s *ProxyService) DeleteGroup(id string) error {
	err := s.store.Update(func(cfg *model.Config) error {
		next := make([]model.ProxyGroup, 0, len(cfg.ProxyGroups))
		for _, g := range cfg.ProxyGroups {
			if g.ID != id {
				next = append(next, g)
			}
		}
		cfg.ProxyGroups = next
		return nil
	})
	if err != nil {
		return err
	}
	_ = s.RebuildRegistry()
	return nil
}

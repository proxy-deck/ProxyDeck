package model

import (
	"strings"
)

const (
	RulePatchVersion = 1

	RuleAddPosTop         = "top"
	RuleAddPosBeforeMatch = "before-match"
	RuleAddPosBottom      = "bottom"
)

// SubscriptionRuleOverride represents a user's diff against a single upstream Clash rule.
type SubscriptionRuleOverride struct {
	OrigRule string `json:"origRule"`
	MatchKey string `json:"matchKey,omitempty"`
	Rule     string `json:"rule,omitempty"`
	Disabled bool   `json:"disabled,omitempty"`
}

// SubscriptionRuleAddition represents a user-added custom Clash rule scoped to a subscription.
type SubscriptionRuleAddition struct {
	ID       string `json:"id"`
	Rule     string `json:"rule"`
	Position string `json:"position,omitempty"` // "top" | "before-match" | "bottom"
	Enabled  bool   `json:"enabled"`
}

// SubscriptionRulePatch stores all user diffs against a subscription's upstream Clash rules.
// It is persisted as a standalone JSON diff file so upstream subscription refreshes never overwrite user edits.
type SubscriptionRulePatch struct {
	Version        int                        `json:"version"`
	SubscriptionID string                     `json:"subscriptionId"`
	UpdatedAt      string                     `json:"updatedAt,omitempty"`
	Overrides      []SubscriptionRuleOverride `json:"overrides,omitempty"`
	Additions      []SubscriptionRuleAddition `json:"additions,omitempty"`
}

// SubscriptionRulePatchInfo bundles a subscription's diff patch with its on-disk diff file path.
type SubscriptionRulePatchInfo struct {
	SubscriptionID string                `json:"subscriptionId"`
	FilePath       string                `json:"filePath"`
	Patch          SubscriptionRulePatch `json:"patch"`
}

// IsEmpty reports whether the patch contains no overrides and no additions.
func (p *SubscriptionRulePatch) IsEmpty() bool {
	return p == nil || (len(p.Overrides) == 0 && len(p.Additions) == 0)
}

// NormalizeSubscriptionRulePatch cleans whitespace, drops no-op entries, and populates defaults.
func NormalizeSubscriptionRulePatch(subID string, patch SubscriptionRulePatch) SubscriptionRulePatch {
	out := SubscriptionRulePatch{
		Version:        RulePatchVersion,
		SubscriptionID: strings.TrimSpace(subID),
		UpdatedAt:      strings.TrimSpace(patch.UpdatedAt),
		Overrides:      make([]SubscriptionRuleOverride, 0, len(patch.Overrides)),
		Additions:      make([]SubscriptionRuleAddition, 0, len(patch.Additions)),
	}
	if out.SubscriptionID == "" {
		out.SubscriptionID = strings.TrimSpace(patch.SubscriptionID)
	}

	seenOrig := make(map[string]int, len(patch.Overrides))
	for _, ov := range patch.Overrides {
		orig := strings.TrimSpace(ov.OrigRule)
		if orig == "" {
			continue
		}
		edited := strings.TrimSpace(ov.Rule)
		if !ov.Disabled && (edited == "" || edited == orig) {
			continue
		}
		mk := strings.TrimSpace(ov.MatchKey)
		if mk == "" {
			mk = ClashRuleMatchKey(orig)
		}
		norm := SubscriptionRuleOverride{
			OrigRule: orig,
			MatchKey: mk,
			Rule:     edited,
			Disabled: ov.Disabled,
		}
		if idx, exists := seenOrig[orig]; exists {
			out.Overrides[idx] = norm
		} else {
			seenOrig[orig] = len(out.Overrides)
			out.Overrides = append(out.Overrides, norm)
		}
	}

	seenAddID := make(map[string]int, len(patch.Additions))
	for _, add := range patch.Additions {
		rule := strings.TrimSpace(add.Rule)
		if rule == "" {
			continue
		}
		pos := strings.TrimSpace(add.Position)
		switch pos {
		case RuleAddPosTop, RuleAddPosBeforeMatch, RuleAddPosBottom:
		default:
			pos = RuleAddPosTop
		}
		id := strings.TrimSpace(add.ID)
		norm := SubscriptionRuleAddition{
			ID:       id,
			Rule:     rule,
			Position: pos,
			Enabled:  add.Enabled,
		}
		if id != "" {
			if idx, exists := seenAddID[id]; exists {
				out.Additions[idx] = norm
				continue
			}
			seenAddID[id] = len(out.Additions)
		}
		out.Additions = append(out.Additions, norm)
	}

	return out
}

// SplitClashRule splits a Clash rule line while respecting nested parentheses in AND/OR/NOT rules.
func SplitClashRule(raw string) (tp, payload, target string, params []string, ok bool) {
	s := strings.TrimSpace(raw)
	if s == "" || strings.HasPrefix(s, "#") {
		return "", "", "", nil, false
	}
	parts := splitClashRuleTokens(s)
	if len(parts) < 2 {
		return "", "", "", nil, false
	}
	tp = strings.ToUpper(strings.TrimSpace(parts[0]))
	if tp == "MATCH" {
		return tp, "", strings.TrimSpace(parts[1]), parts[2:], true
	}
	if len(parts) < 3 {
		return "", "", "", nil, false
	}
	payload = strings.TrimSpace(parts[1])
	target = strings.TrimSpace(parts[2])
	if len(parts) > 3 {
		for _, p := range parts[3:] {
			if v := strings.TrimSpace(p); v != "" {
				params = append(params, v)
			}
		}
	}
	return tp, payload, target, params, true
}

func splitClashRuleTokens(s string) []string {
	var parts []string
	var buf strings.Builder
	depth := 0
	for _, ch := range s {
		switch ch {
		case '(':
			depth++
			buf.WriteRune(ch)
		case ')':
			if depth > 0 {
				depth--
			}
			buf.WriteRune(ch)
		case ',':
			if depth == 0 {
				parts = append(parts, buf.String())
				buf.Reset()
				continue
			}
			buf.WriteRune(ch)
		default:
			buf.WriteRune(ch)
		}
	}
	parts = append(parts, buf.String())
	return parts
}

// ClashRuleMatchKey extracts a stable matcher identity ("TYPE,PAYLOAD" or "MATCH")
// so user edits survive upstream target/param changes during subscription refreshes.
func ClashRuleMatchKey(raw string) string {
	tp, payload, _, _, ok := SplitClashRule(raw)
	if !ok {
		return strings.TrimSpace(raw)
	}
	if tp == "MATCH" {
		return "MATCH"
	}
	if payload == "" {
		return tp
	}
	return tp + "," + payload
}

// ApplySubscriptionRulePatch merges upstream Clash rules with a user's diff patch,
// returning the effective rule list in evaluation priority order.
func ApplySubscriptionRulePatch(upstream []string, patch *SubscriptionRulePatch) []string {
	if patch == nil || patch.IsEmpty() {
		if len(upstream) == 0 {
			return nil
		}
		out := make([]string, len(upstream))
		copy(out, upstream)
		return out
	}

	// Two-pass matching: exact OrigRule first, then fallback to MatchKey (TYPE,PAYLOAD)
	// so upstream target/param updates do not overwrite user modifications.
	matchedOverrideIdx := make([]int, len(upstream))
	for i := range matchedOverrideIdx {
		matchedOverrideIdx[i] = -1
	}
	overrideUsed := make([]bool, len(patch.Overrides))

	origToIdx := make(map[string][]int, len(patch.Overrides))
	for i, ov := range patch.Overrides {
		orig := strings.TrimSpace(ov.OrigRule)
		if orig != "" {
			origToIdx[orig] = append(origToIdx[orig], i)
		}
	}
	for i, raw := range upstream {
		trimmed := strings.TrimSpace(raw)
		if list := origToIdx[trimmed]; len(list) > 0 {
			ovIdx := list[0]
			origToIdx[trimmed] = list[1:]
			matchedOverrideIdx[i] = ovIdx
			overrideUsed[ovIdx] = true
		}
	}

	mkToIdx := make(map[string][]int, len(patch.Overrides))
	for i, ov := range patch.Overrides {
		if overrideUsed[i] {
			continue
		}
		mk := strings.TrimSpace(ov.MatchKey)
		if mk == "" {
			mk = ClashRuleMatchKey(ov.OrigRule)
		}
		if mk != "" {
			mkToIdx[mk] = append(mkToIdx[mk], i)
		}
	}
	for i, raw := range upstream {
		if matchedOverrideIdx[i] >= 0 {
			continue
		}
		mk := ClashRuleMatchKey(raw)
		if list := mkToIdx[mk]; len(list) > 0 {
			ovIdx := list[0]
			mkToIdx[mk] = list[1:]
			matchedOverrideIdx[i] = ovIdx
			overrideUsed[ovIdx] = true
		}
	}

	var topAdds, beforeMatchAdds, bottomAdds []string
	for _, add := range patch.Additions {
		if !add.Enabled {
			continue
		}
		rule := strings.TrimSpace(add.Rule)
		if rule == "" {
			continue
		}
		switch add.Position {
		case RuleAddPosBeforeMatch:
			beforeMatchAdds = append(beforeMatchAdds, rule)
		case RuleAddPosBottom:
			bottomAdds = append(bottomAdds, rule)
		default:
			topAdds = append(topAdds, rule)
		}
	}

	var orphanedOverrides []string
	for i, ov := range patch.Overrides {
		if overrideUsed[i] || ov.Disabled {
			continue
		}
		rule := strings.TrimSpace(ov.Rule)
		if rule != "" {
			orphanedOverrides = append(orphanedOverrides, rule)
		}
	}

	// Build resolved upstream list and record the first MATCH rule index.
	resolvedUpstream := make([]string, 0, len(upstream))
	firstMatchIdx := -1
	for i, raw := range upstream {
		effective := strings.TrimSpace(raw)
		if ovIdx := matchedOverrideIdx[i]; ovIdx >= 0 {
			ov := patch.Overrides[ovIdx]
			if ov.Disabled {
				continue
			}
			if edited := strings.TrimSpace(ov.Rule); edited != "" {
				effective = edited
			}
		}
		if effective == "" {
			continue
		}
		if firstMatchIdx == -1 {
			if tp, _, _, _, ok := SplitClashRule(effective); ok && tp == "MATCH" {
				firstMatchIdx = len(resolvedUpstream)
			}
		}
		resolvedUpstream = append(resolvedUpstream, effective)
	}

	out := make([]string, 0, len(topAdds)+len(resolvedUpstream)+len(orphanedOverrides)+len(beforeMatchAdds)+len(bottomAdds))
	out = append(out, topAdds...)
	if firstMatchIdx >= 0 {
		out = append(out, resolvedUpstream[:firstMatchIdx]...)
		out = append(out, orphanedOverrides...)
		out = append(out, beforeMatchAdds...)
		out = append(out, resolvedUpstream[firstMatchIdx:]...)
	} else {
		out = append(out, resolvedUpstream...)
		out = append(out, orphanedOverrides...)
		out = append(out, beforeMatchAdds...)
	}
	out = append(out, bottomAdds...)
	return out
}

// EffectiveRules returns the subscription's Clash rules after applying any user diff patch.
func (s Subscription) EffectiveRules() []string {
	return ApplySubscriptionRulePatch(s.Rules, s.RulePatch)
}

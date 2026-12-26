package server

import (
	"errors"
	"sort"
	"strings"
	"unicode"
)

type target struct {
	Title    string `json:"title"`
	Category string `json:"category,omitempty"`
}
type option struct {
	target
	id     int64
	solved bool
	score  float64
}

func (o option) label() string { return "【" + o.Category + " / " + o.Title + "】" }
func (o option) stop() string {
	return "团队已有人解出" + o.label() + "，请停止解答该题，或询问用户是否继续。"
}
func normalized(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= 0xff01 && r <= 0xff5e {
			r -= 0xfee0
		}
		if unicode.IsSpace(r) || strings.ContainsRune("'‘’“”\"_-–—", r) {
			return -1
		}
		return unicode.ToLower(r)
	}, s)
}
func digits(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsDigit(r) {
			return r
		}
		return -1
	}, s)
}
func similarity(x, y string) float64 {
	if x == y && x != "" {
		return 1
	}
	a, b := []rune(x), []rune(y)
	n := max(len(a), len(b))
	if min(len(a), len(b)) <= 4 || n > 256 || len(a)-len(b) > 2 || len(b)-len(a) > 2 || digits(x) != digits(y) {
		return 0
	}
	var d [3][257]int
	for j := 0; j <= len(b); j++ {
		d[0][j] = j
	}
	for i, r := range a {
		row, prev, older := &d[(i+1)%3], &d[i%3], &d[(i+2)%3]
		row[0] = i + 1
		for j, t := range b {
			cost := 1
			if r == t {
				cost = 0
			}
			row[j+1] = min(prev[j+1]+1, row[j]+1, prev[j]+cost)
			if i > 0 && j > 0 && a[i-1] == t && b[j-1] == r {
				row[j+1] = min(row[j+1], older[j-1]+1)
			}
		}
	}
	distance := d[len(a)%3][len(b)]
	if distance > 2 {
		return 0
	}
	return 1 - float64(distance)/float64(n)
}
func choose(q target, items []option) (option, error) {
	x, cat := normalized(q.Title), normalized(q.Category)
	var matches []option
	for _, o := range items {
		if q.Category != "" && normalized(o.Category) != cat {
			continue
		}
		if q.Title == o.Title && strings.TrimSpace(q.Title) != "" {
			o.score = 2
		} else {
			o.score = similarity(x, normalized(o.Title))
		}
		if o.score > 0 {
			matches = append(matches, o)
		}
	}
	sort.SliceStable(matches, func(i, j int) bool { return matches[i].score > matches[j].score })
	if len(matches) == 0 || matches[0].score < 0.8 {
		return option{}, errors.New("未找到可靠匹配，请提供完整题名。")
	}
	if len(matches) > 1 && matches[0].score-matches[1].score < 0.099999 {
		msg := "请指定准确题型与题名。候选题目"
		for _, o := range matches[:min(len(matches), 5)] {
			msg += o.label()
		}
		return option{}, errors.New(msg)
	}
	return matches[0], nil
}

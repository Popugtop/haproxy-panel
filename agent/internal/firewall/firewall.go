// Package firewall держит allow-правила ufw для мостов на сервере-выходе: каждому мосту открыт порт выхода.
//
// Безопасность: команда одна (ufw) и вызывается без шелла с фиксированными аргументами; IP и порты проходят строгий
// разбор. Агент только добавляет правила с комментарием Comment и удаляет только такие же: политику по умолчанию,
// SSH и любые чужие правила он не трогает, ufw не включает и не перезагружает.
package firewall

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Comment помечает правила, которыми владеет агент.
const Comment = "popug-bridges"

const maxRules = 500

type Rule struct {
	IP   string `json:"ip"`
	Port int    `json:"port"`
}

type Result struct {
	// Firewall: ufw — правила синхронизированы; none — ufw не установлен или выключен, менять нечего.
	Firewall string `json:"firewall"`
	Added    int    `json:"added"`
	Removed  int    `json:"removed"`
	Total    int    `json:"total"`
	Note     string `json:"note,omitempty"`
}

// Runner запускает ufw; в тестах подменяется.
type Runner interface {
	Run(ctx context.Context, args ...string) ([]byte, error)
}

type ExecRunner struct{}

func (ExecRunner) Run(ctx context.Context, args ...string) ([]byte, error) {
	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return exec.CommandContext(cctx, "ufw", args...).CombinedOutput()
}

type Manager struct {
	Run Runner
	mu  sync.Mutex
}

func New() *Manager { return &Manager{Run: ExecRunner{}} }

// Validate разбирает правила: канонический IP, порт 1..65535, без дублей.
func Validate(in []Rule) ([]Rule, error) {
	if len(in) > maxRules {
		return nil, fmt.Errorf("слишком много правил: %d (максимум %d)", len(in), maxRules)
	}
	seen := map[Rule]bool{}
	var out []Rule
	for _, r := range in {
		a, err := netip.ParseAddr(strings.TrimSpace(r.IP))
		if err != nil || a.IsUnspecified() || a.IsMulticast() || a.IsLoopback() {
			return nil, fmt.Errorf("некорректный IP %q", r.IP)
		}
		if r.Port < 1 || r.Port > 65535 {
			return nil, fmt.Errorf("некорректный порт %d", r.Port)
		}
		c := Rule{IP: a.Unmap().String(), Port: r.Port}
		if !seen[c] {
			seen[c] = true
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Port != out[j].Port {
			return out[i].Port < out[j].Port
		}
		return out[i].IP < out[j].IP
	})
	return out, nil
}

type owned struct {
	Num  int
	Rule Rule
}

// «[ 3] 7444/tcp   ALLOW IN   45.88.176.156   # popug-bridges», у IPv6 после порта «(v6)».
var lineRe = regexp.MustCompile(`^\[\s*(\d+)\]\s+(\d+)/tcp(?:\s+\(v6\))?\s+ALLOW IN\s+(\S+)\s+#\s*` + regexp.QuoteMeta(Comment) + `\s*$`)

// parseOwned достаёт из «ufw status numbered» только правила с нашим комментарием.
func parseOwned(out string) []owned {
	var res []owned
	for _, line := range strings.Split(out, "\n") {
		m := lineRe.FindStringSubmatch(strings.TrimRight(line, "\r "))
		if m == nil {
			continue
		}
		n, _ := strconv.Atoi(m[1])
		p, _ := strconv.Atoi(m[2])
		a, err := netip.ParseAddr(m[3])
		if err != nil {
			continue
		}
		res = append(res, owned{Num: n, Rule: Rule{IP: a.Unmap().String(), Port: p}})
	}
	return res
}

// Sync приводит свои правила к списку want. Если ufw нет или он выключен — ничего не делает и говорит об этом.
func (m *Manager) Sync(ctx context.Context, rules []Rule) (Result, error) {
	want, err := Validate(rules)
	if err != nil {
		return Result{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	out, err := m.Run.Run(ctx, "status", "numbered")
	text := string(out)
	if err != nil {
		var ee *exec.Error
		if errors.As(err, &ee) {
			return Result{Firewall: "none", Note: "ufw не установлен: открывать порт нечем, считаем, что он открыт"}, nil
		}
		return Result{}, fmt.Errorf("ufw status: %v: %s", err, trim(text))
	}
	if strings.Contains(text, "Status: inactive") {
		return Result{Firewall: "none", Note: "ufw выключен: порт не фильтруется, правила не нужны"}, nil
	}

	have := parseOwned(text)
	haveSet := map[Rule]bool{}
	for _, h := range have {
		haveSet[h.Rule] = true
	}
	wantSet := map[Rule]bool{}
	for _, w := range want {
		wantSet[w] = true
	}

	res := Result{Firewall: "ufw", Total: len(want)}
	// Сначала добавляем, потом удаляем: мост не остаётся без доступа, даже если что-то пойдёт не так посередине.
	for _, w := range want {
		if haveSet[w] {
			continue
		}
		if o, err := m.Run.Run(ctx, "allow", "from", w.IP, "to", "any", "port", strconv.Itoa(w.Port), "proto", "tcp", "comment", Comment); err != nil {
			return res, fmt.Errorf("ufw allow %s:%d: %v: %s", w.IP, w.Port, err, trim(string(o)))
		}
		res.Added++
	}
	// Удаляем по номеру с конца, чтобы номера оставшихся не сдвигались; номера берём из свежего вывода.
	var drop []owned
	for _, h := range have {
		if !wantSet[h.Rule] {
			drop = append(drop, h)
		}
	}
	sort.Slice(drop, func(i, j int) bool { return drop[i].Num > drop[j].Num })
	for _, d := range drop {
		if o, err := m.Run.Run(ctx, "--force", "delete", strconv.Itoa(d.Num)); err != nil {
			return res, fmt.Errorf("ufw delete %d: %v: %s", d.Num, err, trim(string(o)))
		}
		res.Removed++
	}
	return res, nil
}

func trim(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

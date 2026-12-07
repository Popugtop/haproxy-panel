// Package ops — закрытый набор операций, которые агент выполняет по команде панели.
//
// Принцип безопасности: операция выбирается по имени из фиксированной таблицы, пути и параметры
// берутся из локального конфига, а не из команды. Произвольных команд, шеллов и путей здесь нет.
package ops

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"

	"popug-bridges/agent/internal/apply"
	"popug-bridges/agent/internal/bans"
	"popug-bridges/agent/internal/checks"
	"popug-bridges/agent/internal/firewall"
	"popug-bridges/agent/internal/haproxy"
	"popug-bridges/agent/internal/proto"
	"popug-bridges/agent/internal/update"
)

type Dispatcher struct {
	HAProxyConfig string
	Applier       *apply.Applier
	Checks        *checks.Runner
	Bans          *bans.Manager
	Firewall      *firewall.Manager
	Updater       *update.Updater
	// Clients отдаёт живую таблицу клиентов; задаётся клиентом агента.
	Clients  func(ctx context.Context) (any, error)
	handlers map[string]func(ctx context.Context, cmd proto.Cmd) (any, error)
}

func New(haproxyConfig string) *Dispatcher {
	d := &Dispatcher{HAProxyConfig: haproxyConfig}
	d.handlers = map[string]func(context.Context, proto.Cmd) (any, error){
		proto.OpPing:        d.ping,
		proto.OpGetConfig:   d.getConfig,
		proto.OpApplyConfig: d.applyConfig,
		proto.OpRunChecks:   d.runChecks,
		proto.OpApplyBans:   d.applyBans,
		proto.OpGetClients:  d.getClients,
		proto.OpUpdateAgent: d.updateAgent,
		proto.OpProbeExit:   d.probeExit,
		proto.OpSyncAllow:   d.syncAllow,
	}
	return d
}

// Handle всегда возвращает Result; неизвестная операция — ok=false, unsupported_op.
func (d *Dispatcher) Handle(ctx context.Context, cmd proto.Cmd) proto.Result {
	res := proto.Result{T: "result", ID: cmd.ID}
	h, ok := d.handlers[cmd.Op]
	if !ok {
		res.Error = proto.Str("unsupported_op: " + truncate(cmd.Op, 64))
		return res
	}
	data, err := h(ctx, cmd)
	res.Data = data // при ошибке данные тоже нужны: вывод HAProxy и признак отката
	if err != nil {
		res.Error = proto.Str(err.Error())
		return res
	}
	res.OK = true
	return res
}

func (d *Dispatcher) ping(context.Context, proto.Cmd) (any, error) {
	return map[string]bool{"pong": true}, nil
}

func (d *Dispatcher) getConfig(context.Context, proto.Cmd) (any, error) {
	b, err := haproxy.ReadConfig(d.HAProxyConfig)
	if err != nil {
		return nil, fmt.Errorf("не удалось прочитать %s: %w", d.HAProxyConfig, err)
	}
	sum := sha256.Sum256(b)
	return proto.ConfigData{Path: d.HAProxyConfig, Content: string(b), SHA256: hex.EncodeToString(sum[:]), Maps: haproxy.ReadReferencedMaps(d.HAProxyConfig, string(b))}, nil
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func (d *Dispatcher) applyConfig(ctx context.Context, cmd proto.Cmd) (any, error) {
	if d.Applier == nil {
		return nil, errors.New("применение конфига не настроено на агенте")
	}
	var args proto.ApplyArgs
	if err := json.Unmarshal(cmd.Args, &args); err != nil {
		return nil, fmt.Errorf("некорректные аргументы apply_config: %w", err)
	}
	res, err := d.Applier.Apply(ctx, args)
	return res, err
}

func (d *Dispatcher) runChecks(ctx context.Context, _ proto.Cmd) (any, error) {
	if d.Checks == nil {
		return nil, errors.New("проверки не настроены на агенте")
	}
	return map[string]any{"results": d.Checks.RunOnce(ctx)}, nil
}

func (d *Dispatcher) applyBans(ctx context.Context, cmd proto.Cmd) (any, error) {
	if d.Bans == nil {
		return nil, errors.New("баны не настроены на агенте")
	}
	var args proto.BansArgs
	if err := json.Unmarshal(cmd.Args, &args); err != nil {
		return nil, fmt.Errorf("некорректные аргументы apply_bans: %w", err)
	}
	return d.Bans.Apply(ctx, args)
}

func (d *Dispatcher) getClients(ctx context.Context, _ proto.Cmd) (any, error) {
	if d.Clients == nil {
		return nil, errors.New("таблица клиентов недоступна")
	}
	return d.Clients(ctx)
}

func (d *Dispatcher) updateAgent(ctx context.Context, cmd proto.Cmd) (any, error) {
	if d.Updater == nil {
		return nil, errors.New("обновление не настроено на агенте")
	}
	var args proto.UpdateArgs
	if err := json.Unmarshal(cmd.Args, &args); err != nil {
		return nil, fmt.Errorf("некорректные аргументы update_agent: %w", err)
	}
	return d.Updater.Update(ctx, args)
}

var (
	probeHostRe = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,255}$`)
	probeSNIRe  = regexp.MustCompile(`^[A-Za-z0-9._-]{1,253}$`)
)

// probeExit — разовая проверка «доходит ли эта нода до host:port с таким SNI»: TCP и TLS-рукопожатие, как у проверок выходов.
// Аргументы жёстко валидируются; ничего, кроме исходящего TCP-соединения, операция не делает.
func (d *Dispatcher) probeExit(ctx context.Context, cmd proto.Cmd) (any, error) {
	var a proto.ProbeArgs
	if err := json.Unmarshal(cmd.Args, &a); err != nil {
		return nil, fmt.Errorf("некорректные аргументы probe_exit: %w", err)
	}
	if !probeHostRe.MatchString(a.Host) || !probeSNIRe.MatchString(a.SNI) || a.Port < 1 || a.Port > 65535 {
		return nil, errors.New("probe_exit: недопустимый адрес, порт или SNI")
	}
	probe := checks.Probe
	if d.Checks != nil && d.Checks.Probe != nil {
		probe = d.Checks.Probe
	}
	r := probe(ctx, proto.CheckTarget{Host: a.Host, Port: a.Port, SNI: a.SNI, Proxy: a.Proxy})
	return map[string]any{"ok": r.OK, "ms": r.Ms, "error": r.Error}, nil
}

// syncAllow приводит allow-правила ufw на этом сервере к списку «IP моста → порт». Только добавляет и удаляет
// правила со своим комментарием; без ufw или при выключенном ufw ничего не меняет (см. пакет firewall).
func (d *Dispatcher) syncAllow(ctx context.Context, cmd proto.Cmd) (any, error) {
	if d.Firewall == nil {
		return nil, errors.New("управление фаерволом не настроено на агенте")
	}
	var a struct {
		Rules []firewall.Rule `json:"rules"`
	}
	if err := json.Unmarshal(cmd.Args, &a); err != nil {
		return nil, fmt.Errorf("некорректные аргументы sync_allow: %w", err)
	}
	return d.Firewall.Sync(ctx, a.Rules)
}

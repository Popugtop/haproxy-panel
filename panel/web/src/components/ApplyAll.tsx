import { CircleCheck, CircleXmark } from '@gravity-ui/icons';
import { Button, Dialog, Icon, Loader, Text } from '@gravity-ui/uikit';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError, type ApplyReply, type ConfigState, type PendingNode } from '../lib/api';
import { usePendingConfig } from '../lib/queries';
import { Notice } from './ui';

type Step = { state: 'wait' | 'run' | 'ok' | 'fail' | 'skip'; text: string };

/**
 * Применяет конфиг на нескольких нодах по очереди. У каждой ноды по-прежнему своя проверка (haproxy -c), своя
 * перезагрузка и свой откат: неудача на одной не останавливает остальные.
 */
export function ApplyAllDialog({ nodes, onClose }: { nodes: PendingNode[]; onClose: () => void }) {
  const qc = useQueryClient();
  const ready = nodes.filter((n) => n.bulk && n.online);
  const skipped = nodes.filter((n) => !(n.bulk && n.online));
  const [steps, setSteps] = useState<Record<string, Step>>({});
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const set = (id: string, s: Step) => setSteps((p) => ({ ...p, [id]: s }));

  const run = async () => {
    setRunning(true);
    for (const n of ready) {
      set(n.nodeId, { state: 'run', text: 'применяю…' });
      try {
        // Хеш берём перед каждым применением: если маршруты изменились, применится актуальная версия.
        const cfg = await api.get<ConfigState>(`/api/nodes/${n.nodeId}/config`);
        if (cfg.inSync) {
          set(n.nodeId, { state: 'skip', text: 'уже актуально' });
          continue;
        }
        const r = await api.post<ApplyReply>(`/api/nodes/${n.nodeId}/config/apply`, { expectedHash: cfg.desired.sha256 });
        set(n.nodeId, r.ok ? { state: 'ok', text: `версия ${r.version?.number ?? ''} применена` } : { state: 'fail', text: r.rolledBack ? `не применилась, нода откатилась: ${r.error ?? ''}` : (r.error ?? 'не удалось') });
      } catch (e) {
        set(n.nodeId, { state: 'fail', text: e instanceof ApiError ? e.message : (e as Error).message });
      }
    }
    setRunning(false);
    setDone(true);
    for (const k of ['config', 'config-pending', 'routes', 'nodes', 'node']) void qc.invalidateQueries({ queryKey: [k] });
  };

  const failed = Object.values(steps).filter((s) => s.state === 'fail').length;
  return (
    <Dialog open onOpenChange={(o) => !o && !running && onClose()} maxWidth="m" fullWidth aria-labelledby="apply-all-title">
      <Dialog.Header caption="Применить конфиг на все ноды" id="apply-all-title" />
      <Dialog.Body>
        <div className="stack">
          {!done && !running && <Text color="secondary">Конфиг применяется по очереди: у каждой ноды своя проверка <span className="mono">haproxy -c</span> и свой откат, неудача на одной не мешает остальным. Диффы посмотрите на странице ноды, если нужно.</Text>}
          {ready.length === 0 && <Notice theme="info">Нет нод, на которые можно применить массово.</Notice>}
          {ready.map((n) => {
            const s = steps[n.nodeId] ?? { state: 'wait' as const, text: 'ждёт очереди' };
            return (
              <div key={n.nodeId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '8px 0', borderBottom: '1px solid var(--g-color-line-generic)' }}>
                <Text variant="subheader-2">{n.nodeName}</Text>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, textAlign: 'right' }}>
                  {s.state === 'run' && <Loader size="s" />}
                  {s.state === 'ok' && <Icon data={CircleCheck} size={14} />}
                  {s.state === 'fail' && <Icon data={CircleXmark} size={14} />}
                  <Text color={s.state === 'ok' ? 'positive' : s.state === 'fail' ? 'danger' : 'secondary'}>{s.text}</Text>
                </span>
              </div>
            );
          })}
          {skipped.length > 0 && (
            <Notice theme="warning" title="Эти ноды применяйте по одной">
              {skipped.map((n) => `${n.nodeName}: ${!n.online ? 'нода не на связи' : n.manualReason}`).join('; ')}. Конфиг, который никто не видел, нельзя заменять без просмотра диффа.
            </Notice>
          )}
          {done && (failed > 0 ? <Notice theme="danger">На {failed} нодах применить не удалось, они откатились на прежний конфиг. Откройте их по одной: там видны причина и вывод haproxy.</Notice> : <Notice theme="success">Готово: конфиг применён на всех нодах.</Notice>)}
        </div>
      </Dialog.Body>
      {done || ready.length === 0 ? (
        <Dialog.Footer onClickButtonApply={onClose} textButtonApply="Закрыть" />
      ) : (
        <Dialog.Footer onClickButtonCancel={onClose} textButtonCancel="Отмена" onClickButtonApply={() => void run()} textButtonApply={`Применить на ${ready.length}`} loading={running} propsButtonApply={{ disabled: running }} />
      )}
    </Dialog>
  );
}

/** Кнопка в заголовке страницы: видна, только когда есть ноды с неприменёнными изменениями. */
export function ApplyAllButton() {
  const q = usePendingConfig();
  const [open, setOpen] = useState(false);
  const nodes = q.data?.nodes ?? [];
  if (nodes.length === 0) return null;
  return (
    <>
      <Button view="outlined-warning" onClick={() => setOpen(true)}>Применить везде ({nodes.length})</Button>
      {open && <ApplyAllDialog nodes={nodes} onClose={() => setOpen(false)} />}
    </>
  );
}

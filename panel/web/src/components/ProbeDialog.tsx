import { flag } from '@popug/protocol/countries';
import { Button, Dialog, Label, Select, Switch, Text, TextInput } from '@gravity-ui/uikit';
import { useMutation } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, ApiError, type ProbeResult } from '../lib/api';
import { useExits, useNodes } from '../lib/queries';
import { useOnOpen } from '../lib/useOnOpen';
import { Field, Notice } from './ui';

const CUSTOM = '_custom';

/**
 * Разовая проверка: доходят ли выбранные ноды до адреса с SNI маршрута. Нужна, чтобы перед добавлением сервера
 * в балансировщик понять, с каких мостов он доступен. Ничего не сохраняет и не меняет.
 */
export function ProbeDialog({ open, onClose, sni, proxy, exitId }: { open: boolean; onClose: () => void; sni: string; proxy: boolean; exitId?: string }) {
  const exits = useExits();
  const nodes = useNodes();
  const [target, setTarget] = useState<string>(CUSTOM);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [sniVal, setSniVal] = useState('');
  const [usePx, setUsePx] = useState(true);
  const [sel, setSel] = useState<string[]>([]);

  useOnOpen(open, () => {
    setTarget(exitId ?? CUSTOM);
    setHost('');
    setPort('443');
    setSniVal(sni);
    setUsePx(proxy);
    setSel((nodes.data?.nodes ?? []).filter((n) => n.status === 'online').map((n) => n.id));
    run.reset();
  });

  const exitList = exits.data?.exits ?? [];
  const picked = exitList.find((e) => e.id === target);
  const addr = picked ? { host: picked.host, port: picked.port } : { host: host.trim(), port: Number(port) };
  const nodeList = nodes.data?.nodes ?? [];
  const options = useMemo(
    () => [{ value: CUSTOM, content: 'Свой адрес…' }, ...exitList.map((e) => ({ value: e.id, content: `${flag(e.country) ? flag(e.country) + ' ' : ''}${e.name} · ${e.host}:${e.port}`, text: `${e.name} ${e.host}` }))],
    [exitList],
  );

  const run = useMutation({
    mutationFn: () => api.post<{ results: ProbeResult[] }>('/api/probe', { host: addr.host, port: addr.port, sni: sniVal.trim(), proxy: usePx, nodeIds: sel }),
  });
  const valid = addr.host !== '' && Number.isInteger(addr.port) && addr.port > 0 && sniVal.trim() !== '' && sel.length > 0;
  const rows = run.data?.results ?? [];
  const okCount = rows.filter((r) => r.state === 'ok').length;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} maxWidth="m" fullWidth aria-labelledby="probe-title">
      <Dialog.Header caption="Проверить доступность с нод" id="probe-title" />
      <Dialog.Body>
        <div className="stack">
          <Text color="secondary">Каждая выбранная нода пробует TCP-соединение и TLS-рукопожатие с этим SNI. Так видно, с каких мостов сервер доступен, ещё до добавления его в маршрут. Ничего не сохраняется.</Text>
          <Field label="Что проверять">
            <Select value={[target]} onUpdate={(v) => setTarget(v[0] ?? CUSTOM)} options={options} filterable width="max" />
          </Field>
          {!picked && (
            <div className="form-grid">
              <Field label="Адрес сервера"><TextInput value={host} onUpdate={setHost} placeholder="203.0.113.21" controlProps={{ className: 'mono' }} /></Field>
              <Field label="Порт"><TextInput value={port} onUpdate={setPort} controlProps={{ className: 'mono', inputMode: 'numeric' }} /></Field>
            </div>
          )}
          <Field label="SNI"><TextInput value={sniVal} onUpdate={setSniVal} placeholder="de.popug.cloud" controlProps={{ className: 'mono' }} /></Field>
          <Switch checked={usePx} onUpdate={setUsePx} content="Отправлять PROXY protocol v2 (как у маршрута)" />
          <Field label="С каких нод" help="По умолчанию все, что сейчас на связи.">
            <Select value={sel} onUpdate={setSel} multiple width="max" options={nodeList.map((n) => ({ value: n.id, content: `${n.name}${n.status === 'online' ? '' : ' · не на связи'}` }))} />
          </Field>
          {run.isError && <Notice theme="danger">{run.error instanceof ApiError ? run.error.message : 'Не удалось запустить проверку'}</Notice>}
          {rows.length > 0 && (
            <>
              <Text variant="subheader-2">Доступен с {okCount} из {rows.length} нод</Text>
              {rows.map((r) => (
                <div key={r.nodeId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '8px 0', borderBottom: '1px solid var(--g-color-line-generic)' }}>
                  <Text variant="subheader-2">{r.nodeName}</Text>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, textAlign: 'right' }}>
                    {r.state === 'ok' && <Label theme="success">работает · {Math.round(r.ms ?? 0)} мс</Label>}
                    {r.state === 'fail' && <Label theme="danger">не доходит</Label>}
                    {r.state === 'skip' && <Label theme="warning">не проверено</Label>}
                    {r.error && <Text color="secondary">{r.error}</Text>}
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      </Dialog.Body>
      <Dialog.Footer onClickButtonCancel={onClose} textButtonCancel="Закрыть" onClickButtonApply={() => run.mutate()} textButtonApply={rows.length ? 'Проверить ещё раз' : 'Проверить'} loading={run.isPending} propsButtonApply={{ disabled: !valid }} />
    </Dialog>
  );
}

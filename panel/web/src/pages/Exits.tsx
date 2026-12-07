import { flag, countryName } from '@popug/protocol/countries';
import { Plus } from '@gravity-ui/icons';
import { Button, Dialog, Icon, Text } from '@gravity-ui/uikit';
import { Table, type TableColumnConfig } from '@gravity-ui/uikit/legacy';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ExitAgentDialog } from '../components/ExitAgentDialog';
import { ExitDialog } from '../components/ExitDialog';
import { FirewallDialog } from '../components/FirewallDialog';
import { EmptyHint, Notice } from '../components/ui';
import { api, ApiError, type ExitFwStatus, type ExitRow } from '../lib/api';
import { useExits } from '../lib/queries';

export function ExitsPage() {
  const qc = useQueryClient();
  const q = useExits();
  const [edit, setEdit] = useState<ExitRow | 'new' | null>(null);
  const [del, setDel] = useState<ExitRow | null>(null);
  const [fw, setFw] = useState<ExitRow | null>(null);
  const [agentFor, setAgentFor] = useState<ExitRow | null>(null);
  const exits = q.data?.exits ?? [];
  const empty = !q.isPending && exits.length === 0;

  // Принудительная проверка правил: агент пересчитывает их прямо сейчас (например, после включения ufw на сервере).
  const [checking, setChecking] = useState<string | null>(null);
  const [checkNote, setCheckNote] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  const recheck = useMutation({
    mutationFn: (id: string) => api.post<{ firewall: ExitFwStatus }>(`/api/exits/${id}/firewall/sync`, {}),
    onMutate: (id) => {
      setChecking(id);
      setCheckNote(null);
    },
    onSuccess: (r, id) => {
      const f = r.firewall;
      setCheckNote({ id, ok: f.ok, text: !f.ok ? `Ошибка: ${f.error}` : f.firewall === 'ufw' ? `ufw: правил ${f.total}, добавлено ${f.added}, убрано ${f.removed}` : (f.note ?? 'ufw нет или выключен') });
      qc.invalidateQueries({ queryKey: ['exits'] });
    },
    onError: (e, id) => setCheckNote({ id, ok: false, text: e instanceof ApiError ? e.message : 'Не удалось проверить' }),
    onSettled: () => setChecking(null),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/api/exits/${id}`),
    onSuccess: () => {
      setDel(null);
      qc.invalidateQueries({ queryKey: ['exits'] });
    },
  });

  const columns: TableColumnConfig<ExitRow>[] = [
    { id: 'name', name: 'Выход', template: (e) => <b>{e.name}</b> },
    { id: 'country', name: 'Страна', template: (e) => (e.country ? <span><span className="flag">{flag(e.country)}</span>{countryName(e.country)}</span> : <span className="secondary">—</span>) },
    { id: 'addr', name: 'Адрес', template: (e) => <span className="mono">{e.host}:{e.port}</span> },
    { id: 'agent', name: 'Агент и фаервол', template: (e) => <AgentCell e={e} note={checkNote?.id === e.id ? checkNote : null} /> },
    { id: 'routes', align: 'end', width: 110, name: 'Маршрутов', template: (e) => e.routes },
    { id: 'act', align: 'end', width: 520, name: '', template: (e) => (
      <span style={{ display: 'inline-flex', gap: 6 }}>
        {e.agent?.status === 'online' && <Button size="s" view="outlined" loading={checking === e.id} onClick={() => recheck.mutate(e.id)}>Проверить правила</Button>}
        <Button size="s" view={e.agent ? 'outlined' : 'outlined-action'} onClick={() => setAgentFor(e)}>{e.agent ? 'Агент' : 'Поставить агент'}</Button>
        <Button size="s" view="outlined" onClick={() => setFw(e)}>Фаервол</Button>
        <Button size="s" view="outlined" onClick={() => setEdit(e)}>Изменить</Button>
        <Button size="s" view="flat-danger" onClick={() => setDel(e)}>Удалить</Button>
      </span>
    ) },
  ];

  return (
    <div className="page">
      <div className="page-head">
        <Text variant="header-2" as="h1">Выходы</Text>
        {!empty && <Button view="action" onClick={() => setEdit('new')}><Icon data={Plus} size={16} />Добавить выход</Button>}
      </div>
      {q.isError && <Notice theme="danger">Не удалось загрузить выходы: {(q.error as Error).message}</Notice>}
      <div className="tbl">
        <Table columns={columns} data={exits} getRowId={(e) => e.id} verticalAlign="middle" width="max" />
        {q.isPending && <EmptyHint title="Загружаю…" />}
        {empty && <EmptyHint title="Выходов пока нет." action={<Button view="action" size="m" onClick={() => setEdit('new')}><Icon data={Plus} size={16} />Добавить выход</Button>}>Выход — зарубежная нода, на которую мост пробрасывает соединения. Один выход можно использовать в нескольких маршрутах.</EmptyHint>}
      </div>
      <FirewallDialog exit={fw} onClose={() => setFw(null)} />
      <ExitAgentDialog exit={agentFor} onClose={() => setAgentFor(null)} />
      <ExitDialog open={edit !== null} onClose={() => setEdit(null)} exit={edit && edit !== 'new' ? edit : undefined} />
      <Dialog open={!!del} onOpenChange={(o) => !o && setDel(null)} maxWidth="s" fullWidth aria-labelledby="exit-del">
        <Dialog.Header caption="Удалить выход?" id="exit-del" />
        <Dialog.Body>
          <Text>«{del?.name}» ({del?.host}:{del?.port}) будет удалён. {del && del.routes > 0 ? 'Он используется в маршрутах, поэтому удалить его не получится: сначала уберите его из них.' : ''}</Text>
          {remove.isError && <div style={{ marginTop: 12 }}><Notice theme="danger">{remove.error instanceof ApiError ? remove.error.message : 'Не удалось удалить'}</Notice></div>}
        </Dialog.Body>
        <Dialog.Footer onClickButtonCancel={() => setDel(null)} textButtonCancel="Отмена" onClickButtonApply={() => del && remove.mutate(del.id)} textButtonApply="Удалить" loading={remove.isPending} propsButtonApply={{ view: 'outlined-danger' }} />
      </Dialog>
    </div>
  );
}

/** Состояние агента выхода и правил фаервола одной строкой. */
function AgentCell({ e, note }: { e: ExitRow; note: { ok: boolean; text: string } | null }) {
  const a = e.agent;
  if (note) return <Text color={note.ok ? 'positive' : 'danger'}>{note.text}</Text>;
  if (!a) return <span className="secondary">нет агента: порт открывают вручную</span>;
  if (a.status === 'pending') return <span className="secondary">ждёт установки</span>;
  if (a.status !== 'online') return <Text color="warning">агент не на связи</Text>;
  const fw = a.firewall;
  if (!fw) return <span className="secondary">подключён, проверяю правила…</span>;
  if (!fw.ok) return <Text color="danger" title={fw.error ?? ''}>ошибка: {fw.error}</Text>;
  if (fw.firewall === 'none') return <span className="secondary" title={fw.note ?? ''}>ufw нет или выключен</span>;
  return <Text color="positive">ufw: {fw.total} правил актуально</Text>;
}

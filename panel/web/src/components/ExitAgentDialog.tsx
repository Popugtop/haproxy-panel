import { CircleCheck } from '@gravity-ui/icons';
import { Dialog, Icon, Text } from '@gravity-ui/uikit';
import { useMutation } from '@tanstack/react-query';
import { api, ApiError, type Enrollment, type ExitRow } from '../lib/api';
import { dateTime } from '../lib/format';
import { useExits } from '../lib/queries';
import { useOnOpen } from '../lib/useOnOpen';
import { CommandBox } from './AddNode';
import { Notice } from './ui';

/**
 * Агент на сервере выхода: сам открывает в ufw порт выхода для всех мостов (и для новых, и для удалённых — правила
 * пересчитываются при любом изменении списка мостов). Окно показывает команду установки и ждёт подключения агента.
 */
export function ExitAgentDialog({ exit, onClose }: { exit: ExitRow | null; onClose: () => void }) {
  const exits = useExits(3_000);
  const issue = useMutation({ mutationFn: (id: string) => api.post<{ enrollment: Enrollment }>(`/api/exits/${id}/agent`, {}) });
  useOnOpen(!!exit, () => {
    issue.reset();
    // Агент уже подключён: новый токен не нужен (и выпуск нового сбросил бы неиспользованный старый).
    if (exit && exit.agent?.status !== 'online') issue.mutate(exit.id);
  });
  const live = exits.data?.exits.find((e) => e.id === exit?.id)?.agent;
  const connected = live?.status === 'online';
  const fw = live?.firewall;
  return (
    <Dialog open={!!exit} onOpenChange={(o) => !o && onClose()} maxWidth="m" fullWidth aria-labelledby="exit-agent-title">
      <Dialog.Header caption={`Агент на выходе «${exit?.name ?? ''}»`} id="exit-agent-title" />
      <Dialog.Body>
        <div className="stack">
          <Text>
            Выполните на сервере выхода (<span className="mono">{exit?.host}</span>) от root. Агент сам открывает в <span className="mono">ufw</span> порт выхода для всех мостов, в том числе для будущих: при добавлении моста правило появится, при удалении исчезнет. Он добавляет и удаляет только свои правила (с комментарием <span className="mono">popug-bridges</span>), SSH и чужие правила не трогает, <span className="mono">ufw</span> не включает.
          </Text>
          {issue.isError && <Notice theme="danger">{issue.error instanceof ApiError ? issue.error.message : 'Не удалось выпустить токен'}</Notice>}
          {issue.data && (
            <>
              <CommandBox text={issue.data.enrollment.command} />
              <Notice theme="warning">Токен одноразовый, действует до {dateTime(issue.data.enrollment.expiresAt)} и больше не будет показан. HAProxy на этот сервер не ставится.</Notice>
            </>
          )}
          {connected ? (
            <Text color="positive">
              <Icon data={CircleCheck} size={16} /> Агент подключился{live?.version ? `, версия ${live.version}` : ''}.{' '}
              {fw ? (fw.ok ? (fw.firewall === 'ufw' ? `Правил в ufw: ${fw.total}.` : (fw.note ?? 'ufw нет или выключен: открывать порт нечем.')) : `Ошибка: ${fw.error}`) : 'Открываю порт мостам…'}
            </Text>
          ) : (
            <Text color="secondary">Жду подключения агента…</Text>
          )}
        </div>
      </Dialog.Body>
      <Dialog.Footer onClickButtonApply={onClose} textButtonApply={connected ? 'Готово' : 'Закрыть'} />
    </Dialog>
  );
}

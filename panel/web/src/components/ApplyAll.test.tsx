import { ThemeProvider } from '@gravity-ui/uikit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingNode } from '../lib/api';
import { ApplyAllDialog } from './ApplyAll';

const get = vi.fn();
const post = vi.fn();
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }));

const node = (id: string, over: Partial<PendingNode> = {}): PendingNode => ({ nodeId: id, nodeName: `нода-${id}`, online: true, pendingApply: true, bulk: true, manualReason: null, ...over });
const mount = (nodes: PendingNode[], onClose = vi.fn()) =>
  render(
    <ThemeProvider theme="dark">
      <QueryClientProvider client={new QueryClient()}>
        <ApplyAllDialog nodes={nodes} onClose={onClose} />
      </QueryClientProvider>
    </ThemeProvider>,
  );

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  get.mockImplementation(async (p: string) => ({ inSync: false, desired: { sha256: `h-${p}` } }));
});

describe('ApplyAllDialog', () => {
  it('применяет по очереди; неудача на одной ноде не останавливает остальные', async () => {
    post.mockImplementation(async (p: string) => (p.includes('/b/') ? { ok: false, rolledBack: true, error: 'haproxy -c упал', version: null } : { ok: true, rolledBack: false, error: null, version: { number: 7 } }));
    mount([node('a'), node('b'), node('c')]);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Применить на 3' }));
    await waitFor(() => expect(screen.getAllByText(/версия 7 применена/)).toHaveLength(2));
    expect(screen.getByText(/нода откатилась: haproxy -c упал/)).toBeTruthy();
    expect(post).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenNthCalledWith(1, '/api/nodes/a/config/apply', { expectedHash: 'h-/api/nodes/a/config' }); // хеш свежий для каждой ноды
    expect(screen.getByText(/На 1 нодах применить не удалось/)).toBeTruthy();
  });

  it('ноды без права на массовое применение и офлайн не трогает и объясняет почему', async () => {
    post.mockResolvedValue({ ok: true, rolledBack: false, error: null, version: { number: 1 } });
    mount([node('a'), node('m', { bulk: false, manualReason: 'конфиг на ноде менялся вручную' }), node('o', { online: false })]);
    expect(screen.getByRole('button', { name: 'Применить на 1' })).toBeTruthy();
    expect(screen.getByText(/нода-m: конфиг на ноде менялся вручную/)).toBeTruthy();
    expect(screen.getByText(/нода-o: нода не на связи/)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Применить на 1' }));
    await waitFor(() => expect(screen.getByText(/конфиг применён на всех нодах/)).toBeTruthy());
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('уже актуальную ноду пропускает без применения', async () => {
    get.mockResolvedValue({ inSync: true, desired: { sha256: 'x' } });
    mount([node('a')]);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Применить на 1' }));
    await waitFor(() => expect(screen.getByText('уже актуально')).toBeTruthy());
    expect(post).not.toHaveBeenCalled();
  });
});

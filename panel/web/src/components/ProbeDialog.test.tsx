import { ThemeProvider } from '@gravity-ui/uikit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProbeDialog } from './ProbeDialog';

vi.mock('../lib/queries', () => ({
  useNodes: () => ({ data: { nodes: [{ id: 'n1', name: 'Aeza', status: 'online' }, { id: 'n2', name: 'Beget', status: 'online' }, { id: 'n3', name: 'Спит', status: 'offline' }] } }),
  useExits: () => ({ data: { exits: [{ id: 'e1', name: 'Германия', host: '203.0.113.21', port: 7444, country: 'de', routes: 1 }] } }),
}));
const post = vi.fn();
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), api: { post: (...a: unknown[]) => post(...a) } }));

const mount = () =>
  render(
    <ThemeProvider theme="dark">
      <QueryClientProvider client={new QueryClient()}>
        <ProbeDialog open onClose={() => {}} sni="de.popug.cloud" proxy exitId="e1" />
      </QueryClientProvider>
    </ThemeProvider>,
  );

beforeEach(() => post.mockReset());

describe('ProbeDialog', () => {
  it('проверяет выбранный выход с онлайн-нод по умолчанию и показывает, откуда он доступен', async () => {
    post.mockResolvedValue({
      results: [
        { nodeId: 'n1', nodeName: 'Aeza', state: 'ok', ms: 41.6, error: null },
        { nodeId: 'n2', nodeName: 'Beget', state: 'fail', ms: null, error: 'TLS: handshake timeout' },
      ],
    });
    mount();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Проверить' }));
    await waitFor(() => expect(screen.getByText('Доступен с 1 из 2 нод')).toBeTruthy());
    expect(post).toHaveBeenCalledWith('/api/probe', { host: '203.0.113.21', port: 7444, sni: 'de.popug.cloud', proxy: true, nodeIds: ['n1', 'n2'] }); // офлайн-нода не выбрана
    expect(screen.getByText('работает · 42 мс')).toBeTruthy();
    expect(screen.getByText('не доходит')).toBeTruthy();
    expect(screen.getByText('TLS: handshake timeout')).toBeTruthy();
  });
});

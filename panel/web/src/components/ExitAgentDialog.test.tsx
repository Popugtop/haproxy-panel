import { ThemeProvider } from '@gravity-ui/uikit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExitRow } from '../lib/api';
import { ExitAgentDialog } from './ExitAgentDialog';

let agent: ExitRow['agent'] = { nodeId: 'x1', status: 'pending', version: null, firewall: null };
vi.mock('../lib/queries', () => ({ useExits: () => ({ data: { exits: [{ id: 'e1', name: 'Швеция', host: '203.0.113.50', port: 7444, routes: 1, agent }] } }) }));
const post = vi.fn();
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), api: { post: (...a: unknown[]) => post(...a) } }));

const exit = { id: 'e1', name: 'Швеция', host: '203.0.113.50', port: 7444, country: 'se', aliases: [], routes: 1, agent: null } as ExitRow;
const mount = () =>
  render(
    <ThemeProvider theme="dark">
      <QueryClientProvider client={new QueryClient()}>
        <ExitAgentDialog exit={exit} onClose={() => {}} />
      </QueryClientProvider>
    </ThemeProvider>,
  );

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue({ enrollment: { token: 't', expiresAt: new Date(Date.now() + 3600e3).toISOString(), command: 'curl -fsSL https://p/install.sh | bash -s -- enr_abc --exit' } });
  agent = { nodeId: 'x1', status: 'pending', version: null, firewall: null };
});

describe('ExitAgentDialog', () => {
  it('для уже подключённого агента не выпускает новый токен', async () => {
    agent = { nodeId: 'x1', status: 'online', version: '0.3.0', firewall: null };
    render(
      <ThemeProvider theme="dark">
        <QueryClientProvider client={new QueryClient()}>
          <ExitAgentDialog exit={{ ...exit, agent }} onClose={() => {}} />
        </QueryClientProvider>
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Агент подключился/)).toBeTruthy());
    expect(post).not.toHaveBeenCalled();
  });

  it('выпускает токен при открытии и показывает команду с --exit, пока агент не подключился', async () => {
    mount();
    await waitFor(() => expect(screen.getByText(/bash -s -- enr_abc --exit/)).toBeTruthy());
    expect(post).toHaveBeenCalledWith('/api/exits/e1/agent', {});
    expect(screen.getByText('Жду подключения агента…')).toBeTruthy();
  });

  it('после подключения показывает число правил в ufw', async () => {
    agent = { nodeId: 'x1', status: 'online', version: '0.3.0', firewall: { at: 1, ok: true, firewall: 'ufw', added: 3, removed: 0, total: 3, note: null, error: null } };
    mount();
    await waitFor(() => expect(screen.getByText(/Агент подключился, версия 0.3.0/)).toBeTruthy());
    expect(screen.getByText(/Правил в ufw: 3/)).toBeTruthy();
  });
});

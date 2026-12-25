/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import BackfillTab from '../views/rag/BackfillTab.vue';
import api from '../api';

let consoleErrorSpy;

vi.mock('../api', () => ({
  default: {
    getHeartbeatSettings: vi.fn(),
    updateHeartbeatSettings: vi.fn(),
    getBackfillConfig: vi.fn(),
    getBackfillStatus: vi.fn(),
    updateBackfillConfig: vi.fn(),
    startManualBackfill: vi.fn(),
    pauseManualBackfill: vi.fn(),
    resumeManualBackfill: vi.fn(),
    clearManualBackfill: vi.fn(),
    pauseTextUpdate: vi.fn(),
    resumeTextUpdate: vi.fn()
  }
}));

describe('BackfillTab.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    global.alert = vi.fn();
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    vi.useRealTimers();
  });

  const mountComponent = () => mount(BackfillTab);

  const mockConfigEndpoints = () => {
    api.getHeartbeatSettings.mockResolvedValue({
      heartbeat_timeout: 30000, heartbeat_interval: 5000, max_wait_time: 60000
    });
    api.getBackfillConfig.mockResolvedValue({
      realtime_embedding_enabled: true,
      idle_backfill_enabled: true,
      idle_threshold: 30000,
      idle_batch_size: 10,
      scheduled_backfill_enabled: true,
      scheduled_backfill_time: '02:00',
      scheduled_backfill_batch_size: 100,
      scheduled_backfill_max_duration: 3600000
    });
    api.getBackfillStatus.mockResolvedValue({
      manual: { status: 'running', processed: 10, total: 100, eta: 120 },
      embeddingAvailability: {
        status: 'available',
        cooldownUntil: null,
        lastError: null,
        failureCount: 0
      },
      pending: 7,
      pendingBreakdown: { text: 2, image: 5 }
    });
    api.updateHeartbeatSettings.mockResolvedValue({ data: { success: true } });
    api.updateBackfillConfig.mockResolvedValue({ data: { success: true } });
    api.startManualBackfill.mockResolvedValue({ data: { success: true } });
    api.pauseManualBackfill.mockResolvedValue({ data: { success: true } });
    api.resumeManualBackfill.mockResolvedValue({ data: { success: true } });
    api.clearManualBackfill.mockResolvedValue({ data: { success: true } });
  };

  it('renders pending breakdown for text and image', async () => {
    mockConfigEndpoints();

    const wrapper = mountComponent();
    await flushPromises();

    expect(wrapper.text()).toContain('Pending Embeddings:');
    expect(wrapper.text()).toContain('Text 2');
    expect(wrapper.text()).toContain('Image 5');

    wrapper.unmount();
  });

  it('formats ETA from seconds to human readable', async () => {
    mockConfigEndpoints();

    const wrapper = mountComponent();
    await flushPromises();

    expect(wrapper.text()).toContain('ETA: 2m 0s');

    wrapper.unmount();
  });

  it('shows provider cooldown state and disables start and resume', async () => {
    api.getHeartbeatSettings.mockResolvedValue({
      heartbeat_timeout: 30000, heartbeat_interval: 5000, max_wait_time: 60000
    });
    api.getBackfillConfig.mockResolvedValue({
      realtime_embedding_enabled: true,
      idle_backfill_enabled: true,
      idle_threshold: 30000,
      idle_batch_size: 10,
      scheduled_backfill_enabled: true,
      scheduled_backfill_time: '02:00',
      scheduled_backfill_batch_size: 100,
      scheduled_backfill_max_duration: 3600000
    });
    api.getBackfillStatus.mockResolvedValue({
      manual: { status: 'paused', processed: 10, total: 100, eta: 120 },
      embeddingAvailability: {
        status: 'cooldown',
        cooldownUntil: '2026-03-28T00:00:00.000Z',
        lastError: 'connect ETIMEDOUT 192.168.50.95:11434',
        failureCount: 4
      },
      pending: 7,
      pendingBreakdown: { text: 2, image: 5 }
    });

    const wrapper = mountComponent();
    await flushPromises();

    expect(wrapper.text()).toContain('Embedding provider cooling down');
    expect(wrapper.text()).toContain('connect ETIMEDOUT 192.168.50.95:11434');
    expect(wrapper.text()).toContain('Failure count: 4');

    const buttons = wrapper.findAll('button');
    expect(buttons[0].attributes('disabled')).toBeDefined();
    expect(buttons[2].attributes('disabled')).toBeDefined();

    wrapper.unmount();
  });

  it('saves heartbeat and scheduled backfill settings with the converted duration', async () => {
    mockConfigEndpoints();

    const wrapper = mountComponent();
    await flushPromises();

    const numberInputs = wrapper.findAll('input[type="number"]');
    await numberInputs[0].setValue('45000');
    await numberInputs[1].setValue('7000');
    await numberInputs[2].setValue('90000');
    await numberInputs[6].setValue('90');

    const saveButton = wrapper.findAll('button').find((button) => button.text().includes('Save Queue Settings'));
    await saveButton.trigger('click');
    await flushPromises();

    expect(api.updateHeartbeatSettings).toHaveBeenCalledWith({
      heartbeat_timeout: 45000,
      heartbeat_interval: 7000,
      max_wait_time: 90000
    });
    expect(api.updateBackfillConfig).toHaveBeenCalledWith(expect.objectContaining({
      realtime_embedding_enabled: true,
      idle_backfill_enabled: true,
      scheduled_backfill_enabled: true,
      scheduled_backfill_max_duration: 5400000
    }));
    expect(wrapper.text()).toContain('Queue settings saved successfully');

    wrapper.unmount();
  });

  it('alerts when starting manual backfill fails', async () => {
    mockConfigEndpoints();
    api.getBackfillStatus.mockResolvedValueOnce({
      manual: { status: 'idle', processed: 0, total: 0, eta: null },
      embeddingAvailability: { status: 'available' },
      pending: 7,
      pendingBreakdown: { text: 2, image: 5 }
    });
    api.startManualBackfill.mockRejectedValueOnce({
      response: {
        data: {
          error: 'provider is cooling down'
        }
      }
    });

    const wrapper = mountComponent();
    await flushPromises();

    const startButton = wrapper.findAll('button').find((button) => button.text() === 'Start');
    await startButton.trigger('click');
    await flushPromises();

    expect(api.startManualBackfill).toHaveBeenCalledWith({});
    expect(global.alert).toHaveBeenCalledWith('provider is cooling down');
    expect(consoleErrorSpy).toHaveBeenCalledWith('Failed to start backfill:', expect.anything());

    wrapper.unmount();
  });

  it('runs pause, resume, and clear actions against the manual backfill controls', async () => {
    mockConfigEndpoints();

    const wrapper = mountComponent();
    await flushPromises();

    api.getBackfillStatus.mockResolvedValueOnce({
      manual: { status: 'paused', processed: 10, total: 100, eta: 120 },
      embeddingAvailability: { status: 'available' },
      pending: 7,
      pendingBreakdown: { text: 2, image: 5 }
    });

    let buttons = wrapper.findAll('button');
    await buttons[1].trigger('click');
    await flushPromises();

    api.getBackfillStatus.mockResolvedValueOnce({
      manual: { status: 'idle', processed: 0, total: 0, eta: null },
      embeddingAvailability: { status: 'available' },
      pending: 0,
      pendingBreakdown: { text: 0, image: 0 }
    });
    buttons = wrapper.findAll('button');
    await buttons[2].trigger('click');
    await flushPromises();

    api.getBackfillStatus.mockResolvedValueOnce({
      manual: { status: 'idle', processed: 0, total: 0, eta: null },
      embeddingAvailability: { status: 'available' },
      pending: 0,
      pendingBreakdown: { text: 0, image: 0 }
    });
    buttons = wrapper.findAll('button');
    await buttons[3].trigger('click');
    await flushPromises();

    expect(api.pauseManualBackfill).toHaveBeenCalledTimes(1);
    expect(api.resumeManualBackfill).toHaveBeenCalledTimes(1);
    expect(api.clearManualBackfill).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  describe('similar-title data', () => {
    const textUpdate = (overrides = {}) => ({
      status: 'running',
      total: 200,
      done: 50,
      remaining: 150,
      skipped: 0,
      progress: 25,
      lastError: null,
      retryAt: null,
      usesRemoteProvider: false,
      controls: { canPause: true, canResume: false, canRetryNow: false },
      presentation: { statusLabel: 'Updating', headline: 'Updating similar-title data', detail: '50 of 200', tone: 'info' },
      ...overrides
    });
    const mountWith = async (status) => {
      mockConfigEndpoints();
      api.getBackfillStatus.mockResolvedValue({ manual: { status: 'idle' }, embeddingAvailability: { status: 'available' }, textUpdate: status });
      const wrapper = mountComponent();
      await flushPromises();
      return { wrapper, card: wrapper.get('[data-testid="text-update"]') };
    };
    const buttonLabels = (card) => card.findAll('button').map((button) => button.text());

    it('shows how many titles are done and how many remain', async () => {
      const { wrapper, card } = await mountWith(textUpdate());

      expect(card.text()).toContain('Updating similar-title data');
      expect(card.text()).toContain('50 of 200 updated');
      expect(card.text()).toContain('150 remaining');
      expect(card.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('25');
      expect(card.text()).not.toContain('remote embedding provider');
      expect(card.text()).not.toContain('Last error');
      expect(buttonLabels(card)).toEqual(['Pause Update']);
      wrapper.unmount();
    });

    it.each([
      ['running', null],
      ['waiting', 'invented database error']
    ])('shows how far the keyword search update is while it is %s', async (status, lastError) => {
      const { wrapper, card } = await mountWith(textUpdate({ keywordSearch: { status, checked: 400, total: 1200, lastError } }));

      const line = card.get('[data-testid="keyword-search-update"]').text();
      expect(line).toContain('400 of 1200 titles checked');
      expect(line.includes('Last error: invented database error')).toBe(lastError !== null);
      wrapper.unmount();
    });

    it('gives no count for the keyword search update before its first pass', async () => {
      const { wrapper, card } = await mountWith(textUpdate({ keywordSearch: { status: 'waiting', checked: 0, total: 0, lastError: null } }));

      const line = card.get('[data-testid="keyword-search-update"]').text();
      expect(line).toContain('Keyword search data is also updated');
      expect(line).not.toContain('titles checked');
      wrapper.unmount();
    });

    it.each([[undefined], [{ status: 'complete', checked: 0, total: 0, lastError: null }], [{ status: 'unknown', checked: 0, total: 0, lastError: null }]])(
      'leaves out the keyword search line when nothing is left to show', async (keywordSearch) => {
        const { wrapper, card } = await mountWith(textUpdate({ keywordSearch }));

        expect(card.find('[data-testid="keyword-search-update"]').exists()).toBe(false);
        wrapper.unmount();
      });

    it('shows the waiting reason, last error, next attempt and cost note', async () => {
      const { wrapper, card } = await mountWith(textUpdate({
        status: 'waiting',
        skipped: 4,
        lastError: 'invented provider error',
        retryAt: '2031-01-01T10:00:00.000Z',
        usesRemoteProvider: true,
        controls: { canPause: true, canResume: false, canRetryNow: true },
        presentation: { statusLabel: 'Waiting', headline: 'Similar-title data update waiting', detail: 'The last requests failed.', tone: 'warning' }
      }));

      expect(card.text()).toContain('The last requests failed.');
      expect(card.text()).toContain('Last error: invented provider error');
      expect(card.text()).toContain('Next attempt after');
      expect(card.text()).toContain('4 to retry later');
      expect(card.text()).toContain('one request to your remote embedding provider');
      expect(buttonLabels(card)).toEqual(['Pause Update', 'Retry Now']);

      await card.findAll('button')[1].trigger('click');
      await flushPromises();
      expect(api.resumeTextUpdate).toHaveBeenCalledTimes(1);
      wrapper.unmount();
    });

    it('pauses and resumes the update and reloads the status', async () => {
      const { wrapper, card } = await mountWith(textUpdate());
      api.getBackfillStatus.mockResolvedValue({ textUpdate: textUpdate({
        status: 'paused',
        controls: { canPause: false, canResume: true, canRetryNow: false }
      }) });

      await card.get('button').trigger('click');
      await flushPromises();
      expect(api.pauseTextUpdate).toHaveBeenCalledTimes(1);
      expect(buttonLabels(card)).toEqual(['Resume Update']);

      await card.get('button').trigger('click');
      await flushPromises();
      expect(api.resumeTextUpdate).toHaveBeenCalledTimes(1);
      wrapper.unmount();
    });

    it.each(['pauseTextUpdate', 'resumeTextUpdate'])('reports a failed %s', async (action) => {
      const canPause = action === 'pauseTextUpdate';
      const { wrapper, card } = await mountWith(textUpdate({ controls: { canPause, canResume: !canPause, canRetryNow: false } }));
      api[action].mockRejectedValueOnce(new Error('request failed'));

      await card.get('button').trigger('click');
      await flushPromises();
      expect(global.alert).toHaveBeenCalledWith('request failed');
      wrapper.unmount();
    });

    it('shows neither progress nor actions when nothing remains', async () => {
      const { wrapper, card } = await mountWith(textUpdate({
        status: 'complete',
        done: 200,
        remaining: 0,
        progress: 100,
        controls: { canPause: false, canResume: false, canRetryNow: false },
        presentation: { statusLabel: 'Up to date', headline: 'Similar-title data is up to date', detail: '', tone: 'success' }
      }));

      expect(card.text()).toContain('Similar-title data is up to date');
      expect(card.find('[role="progressbar"]').exists()).toBe(false);
      expect(card.findAll('button')).toHaveLength(0);
      wrapper.unmount();
    });
  });
});

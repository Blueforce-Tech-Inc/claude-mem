import { describe, expect, it } from 'bun:test';
import { logAccessUnavailableMessage } from '../../src/ui/viewer/components/logs-availability';

describe('viewer log availability', () => {
  it('treats disabled and unauthorized log APIs as a read-only production state', () => {
    for (const status of [401, 403, 404]) {
      expect(logAccessUnavailableMessage(status)).toBe('生产环境已禁用在线日志查看。');
    }
  });

  it('keeps genuine server failures on the error path', () => {
    expect(logAccessUnavailableMessage(500)).toBeNull();
  });
});

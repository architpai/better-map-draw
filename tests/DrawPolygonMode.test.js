import { describe, expect, it, vi } from 'vitest';
import { DrawPolygonMode } from '../src/modes/DrawPolygonMode.js';
import { DrawHoleMode } from '../src/modes/DrawHoleMode.js';

describe.each([DrawPolygonMode, DrawHoleMode])('%s teardown', (Mode) => {
  it('cancels a pending preview frame', () => {
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame');
    const mode = new Mode({ map: null, _getPlugin: () => null });
    mode.onSetup();
    mode._previewFrame = 42;

    mode.onStop();

    expect(cancel).toHaveBeenCalledWith(42);
    expect(mode._previewFrame).toBeNull();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { DrawRectangleMode } from '../src/modes/DrawRectangleMode.js';

describe('DrawRectangleMode teardown', () => {
  it('cancels a pending preview frame', () => {
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame');
    const map = { on: vi.fn(), off: vi.fn() };
    const mode = new DrawRectangleMode({ map, _getPlugin: () => null });
    mode.onSetup();
    mode._previewFrame = 42;

    mode.onStop();

    expect(cancel).toHaveBeenCalledWith(42);
    expect(mode._previewFrame).toBeNull();
  });
});

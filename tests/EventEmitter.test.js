import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from '../src/core/EventEmitter.js';

// EventEmitter requires a map instance (may be null/undefined when used standalone)
describe('EventEmitter', () => {
  it('calls registered listener on fire', () => {
    const ee = new EventEmitter(null);
    const cb = vi.fn();
    ee.on('test', cb);
    ee.fire('test', { data: 1 });
    expect(cb).toHaveBeenCalledOnce();
  });

  it('listener receives event data merged with type and target', () => {
    const ee = new EventEmitter(null);
    const cb = vi.fn();
    ee.on('test', cb);
    ee.fire('test', { data: 1 });
    expect(cb).toHaveBeenCalledWith(expect.objectContaining({ data: 1, type: 'test' }));
  });

  it('off() removes a listener', () => {
    const ee = new EventEmitter(null);
    const cb = vi.fn();
    ee.on('test', cb);
    ee.off('test', cb);
    ee.fire('test', {});
    expect(cb).not.toHaveBeenCalled();
  });

  it('does not throw when firing an event with no listeners', () => {
    const ee = new EventEmitter(null);
    expect(() => ee.fire('none', {})).not.toThrow();
  });

  it('continues firing other listeners when one throws', () => {
    const ee = new EventEmitter(null);
    const bad = vi.fn(() => { throw new Error('handler error'); });
    const good = vi.fn();
    ee.on('test', bad);
    ee.on('test', good);
    expect(() => ee.fire('test', {})).not.toThrow();
    expect(good).toHaveBeenCalledOnce();
  });

  it('clear() removes all listeners', () => {
    const ee = new EventEmitter(null);
    const cb = vi.fn();
    ee.on('test', cb);
    ee.clear();
    ee.fire('test', {});
    expect(cb).not.toHaveBeenCalled();
  });
});

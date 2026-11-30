// The in-process event bus (backend/src/events): listeners run after the
// publisher has moved on, and a failing listener never reaches the publisher
// or the other listeners.

const events = require('../../backend/src/events');

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('event bus', () => {
  afterEach(() => events.unsubscribeAll('test.event'));

  test('delivers the payload to every listener, after publish has returned', async () => {
    const seen = [];
    events.subscribe('test.event', (p) => seen.push(['a', p.n]));
    events.subscribe('test.event', (p) => seen.push(['b', p.n]));
    events.publish('test.event', { n: 1 });
    expect(seen).toEqual([]); // not called synchronously
    await tick();
    expect(seen).toEqual([['a', 1], ['b', 1]]);
  });

  test('a throwing or rejecting listener is logged and does not stop the others', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    const seen = [];
    events.subscribe('test.event', () => { throw new Error('boom'); });
    events.subscribe('test.event', async () => { throw new Error('async boom'); });
    events.subscribe('test.event', (p) => seen.push(p.n));
    expect(() => events.publish('test.event', { n: 2 })).not.toThrow();
    await tick();
    expect(seen).toEqual([2]);
    errors.mockRestore();
  });

  test('unsubscribe removes one listener; publishing with no listeners is fine', async () => {
    const seen = [];
    const a = (p) => seen.push(`a${p.n}`);
    const b = (p) => seen.push(`b${p.n}`);
    events.subscribe('test.event', a);
    events.subscribe('test.event', b);
    events.unsubscribe('test.event', a);
    events.publish('test.event', { n: 3 });
    events.publish('nobody.listens', { n: 4 });
    await tick();
    expect(seen).toEqual(['b3']);
  });
});

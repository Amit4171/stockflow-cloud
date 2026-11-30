// A small in-process event bus. Services announce what happened
// ("stock.changed", "import.completed"); listeners such as channel sync react.
// This keeps the inventory engine free of any knowledge about Shopify, Tally
// or WhatsApp.
//
// Events are a speed-up, not the source of truth: if the server restarts
// between an event and its listener, nothing is lost, because the periodic
// sync jobs compare StockFlow's figures with what each channel was last sent.
// Listener errors are logged and never reach the code that published.

const { EventEmitter } = require('events');
const logger = require('../utils/logger');

const bus = new EventEmitter();
bus.setMaxListeners(50);

function publish(name, payload) {
  for (const listener of bus.listeners(name)) {
    Promise.resolve()
      .then(() => listener(payload))
      .catch((err) => logger.error(`[events] ${name} listener failed: ${err.message}`));
  }
}

const subscribe = (name, listener) => bus.on(name, listener);
const unsubscribe = (name, listener) => bus.off(name, listener);
const unsubscribeAll = (name) => bus.removeAllListeners(name);

module.exports = { publish, subscribe, unsubscribe, unsubscribeAll };

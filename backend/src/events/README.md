# events

In-process event bus (`index.js`). Services publish, listeners react.

| event | published by | payload | listeners |
|---|---|---|---|
| `stock.changed` | `models/Inventory.js` (every balance change, whatever caused it) | `{ tenant, unit, product }` | `integrations/core/scheduler.js` (queues a debounced stock push for that unit's connections) |
| `import.completed` | `inventory/importService.js` | `{ tenant, importId, number, skus[] }` | - |

Events only make things faster. The sync jobs also compare figures on a
timer, so a lost event (server restart) never means a channel stays wrong.
Listener errors are logged and never break the code that published.

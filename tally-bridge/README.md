# StockFlow Tally Bridge

A small Node.js program that runs on the Windows PC where TallyPrime is
installed. It connects that TallyPrime to StockFlow Cloud.

**Why a bridge?** TallyPrime only answers HTTP requests on the PC it runs on
(port 9000 by default). Opening that port to the internet would be unsafe, so
the bridge talks to Tally on `localhost` and makes **outgoing** HTTPS calls to
StockFlow. Nothing on the internet ever connects in to the customer's PC.

## What it does

| Every | What | Direction |
|---|---|---|
| 30 seconds | Heartbeat: is Tally answering, which companies are open; picks up commands from the StockFlow screen (sync now, read stock now, test) | bridge → StockFlow |
| 10 seconds | Asks StockFlow for vouchers waiting to be posted, imports them into Tally one at a time (300 ms apart) and reports each result | StockFlow → Tally |
| 6 hours | Reads the list of stock items and godowns from Tally | Tally → StockFlow |
| 1 hour | Reads closing stock per stock item from Tally | Tally → StockFlow |

Vouchers are inventory-only (Receipt Note, Delivery Note, Rejections In,
Stock Journal). Every voucher carries a fixed `REMOTEID`, so sending the same
voucher twice alters it in Tally instead of creating a duplicate. A Tally
response counts as a success only when it has no `LINEERROR` and created or
altered something.

When Tally is closed the bridge stops posting and keeps checking; nothing is
lost because the vouchers wait in StockFlow. When StockFlow says the bridge
token is no longer valid (revoked, or a newer bridge paired), the bridge stops
completely and exits with code 2.

## Folder layout

| Path | For |
|---|---|
| `src/index.js` | Command line: `pair`, `run`, `once`, `status`, `test-tally` |
| `src/bridge.js` | The sync loop (timers, back-off, stop on 401) |
| `src/tallyClient.js` | Talks XML to TallyPrime |
| `src/cloudClient.js` | Talks JSON to StockFlow (`/api/tally-bridge/*`) |
| `src/config.js`, `src/secretStore.js` | Settings file and token storage |
| `src/logger.js` | Console + `bridge.log` (rolled over at 5 MB) |
| `src/simulator.js`, `scripts/fake-tally.js` | A fake TallyPrime for development and tests |
| `src/xml.js` | Loads the Tally XML helpers shared with the cloud (`shared/utilities/tallyXml.js`) |
| `scripts/package.js` | Builds a copy-to-the-PC folder in `dist/stockflow-tally-bridge` |
| `installer/` | Task Scheduler scripts for Windows and the install guide |
| `config/bridge.example.json` | Every setting with its default |
| `tests/` | `node --test` tests against the simulator |

The bridge has **no npm dependencies**. It needs Node.js 18.17 or newer
(for the built-in `fetch`).

## Settings and the token

Settings live in `config.json` in:

- Windows: `C:\ProgramData\StockFlow\TallyBridge\`
- Linux/macOS (development): `~/.stockflow-tally-bridge/`
- or any folder named in the `TALLY_BRIDGE_HOME` environment variable (tests,
  or two bridges on one PC).

| Setting | Default | Meaning |
|---|---|---|
| `serverUrl` | (set by `pair`) | StockFlow address |
| `tallyUrl` | `http://127.0.0.1:9000` | Where TallyPrime listens |
| `postEverySeconds` | 10 | How often to ask for vouchers |
| `mastersEveryMinutes` | 360 | How often to read items and godowns |
| `stockEveryMinutes` | 60 | How often to read closing stock |
| `voucherGapMs` | 300 | Pause between two vouchers, so Tally is not flooded |
| `tallyTimeoutMs` | 30000 | How long to wait for Tally to answer |

The bridge token is never written in plain text on Windows: it is encrypted
with the Windows Data Protection API (machine scope), so a copied
`config.json` is useless on another PC. On Linux/macOS it is stored in the
config file, which is created readable by its owner only. StockFlow stores
only a SHA-256 hash of the token.

## Installing on a customer PC

See [installer/README.md](installer/README.md). In short:

```bat
node src\index.js pair --server https://your-stockflow-address --code ABCD-EFGH
node src\index.js status
node src\index.js once
powershell -ExecutionPolicy Bypass -File installer\install-task.ps1
```

The pairing code comes from **Integrations > Tally** in StockFlow. It works
once and expires after 15 minutes.

## Trying it without TallyPrime

The simulator answers the same XML requests as TallyPrime (company list,
stock items, godowns, closing stock, voucher import) for a demo company,
keeps stock in memory and refuses vouchers for unknown items or godowns the
way Tally does.

```bash
# 1. a fake Tally on port 9100
node scripts/fake-tally.js --port 9100
# 2. in StockFlow: Integrations > Tally > Connect Tally, copy the code
# 3. pair this bridge with it and start syncing
node src/index.js pair --server http://localhost:4000 --code ABCD-EFGH --tally http://127.0.0.1:9100
node src/index.js run
```

While it talks to the simulator, StockFlow shows the connection as
**Pending external configuration**: nothing reaches a real Tally company.

## Tests and packaging

```bash
npm run test:bridge            # from the repository root (node --test)
node scripts/package.js        # builds dist/stockflow-tally-bridge
```

The repository's Jest suite also runs this bridge end to end against the
simulator and a real StockFlow API (`tests/integration/tally.test.js`).

## Not yet proven

- The PowerShell installer scripts and the DPAPI token storage have not been
  run on a real Windows PC. Treat the first installation as a pilot.
- The XML has been written from Tally's documented formats and tested
  against the simulator only. The checklist for the first run against a real
  TallyPrime is in `docs/integrations/tally.md` ("What still needs a real
  TallyPrime").

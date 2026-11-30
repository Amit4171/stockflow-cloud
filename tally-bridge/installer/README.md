# Installing the Tally Bridge on a Windows PC

1. Install Node.js 18 or newer (LTS) from nodejs.org on the PC that runs TallyPrime.
2. In TallyPrime: **F1 Help > Settings > Connectivity > Client/Server configuration**:
   set *TallyPrime acts as* **Both** (or Server), *Port* **9000**. Keep this port
   closed in the firewall to everything except this PC.
3. Copy the packaged bridge folder (`npm run package` in `tally-bridge/`, then
   zip `dist/stockflow-tally-bridge`) to e.g. `C:\StockFlow\TallyBridge`.
4. In StockFlow: **Integrations > Tally > Connect Tally** (or **New pairing code** on an existing connection). Copy the pairing code; it works once and expires after 15 minutes.
5. In a command prompt in that folder:
   `node src\index.js pair --server https://your-stockflow-address --code ABCD-EFGH`
6. Check: `node src\index.js status` (should list your Tally company), then
   `node src\index.js once` for one sync pass.
7. Start it with Windows (administrator PowerShell):
   `powershell -ExecutionPolicy Bypass -File installer\install-task.ps1`

To remove: `installer\uninstall-task.ps1`, then **Revoke bridge** in StockFlow.

These scripts use only Task Scheduler and icacls, which ship with Windows.
They have not yet been run on a real Windows PC (the project is built and
tested on Linux); treat the first install as a pilot.

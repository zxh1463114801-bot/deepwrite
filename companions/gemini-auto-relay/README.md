# Gemini Auto Relay (Windows only)

Optional companion for DeepWrite's Gemini relay. Requires Node.js 24.2+, a packaged DeepWrite installation, and Chrome/Edge with a dedicated Gemini conversation. No npm dependencies are needed.

```powershell
node setup.mjs --deepwrite-dir "C:\Apps\DeepWrite" --target-url "https://gemini.google.com/app/abcdef123"
# Optional: --node-path "C:\Program Files\nodejs\node.exe"
.\start.ps1
node status.mjs
.\stop.ps1
```

Supply your own absolute paths and conversation URL. Setup does not start anything. It generates local secrets, extension identity, paths and browser manifest under ignored files. Repeat setup preserves the token and identity. Never publish runtime or generated extension configuration. Rerun setup and reload the extension after moving installations.

Load `extension/` as an unpacked extension. Keep the dedicated Gemini conversation open with an empty composer and enable the extension there. It sends only on its bound conversation, preserves user drafts and does not steal focus. A send intent is persisted before clicking; uncertain deliveries are not automatically sent again.

Enable DeepWrite MCP and approve the `deepwrite-gemini-auto-relay` client through the real application. Configure your own preset/team and register the Gemini relay model using DeepWrite's real Electron interface; editing JSON is not model registration. No user presets, teams, manuscripts, chats, credentials or approvals are included. There is no automatic permission bypass. Start DeepWrite yourself: this companion blocks application autolaunch. Authorization denial blocks polling until the companion restarts.

`run.ps1` runs in the foreground. `start.ps1` compiles bundled `supervisor-host.cs` into ignored runtime using the Windows .NET Framework compiler and launches without a console. `install-login.ps1` optionally installs a per-user scheduled task; setup never installs it. Remove that task in Windows Task Scheduler to disable login startup. Execution policy is not bypassed.

Transport is static: the configured packaged Electron executable runs its packaged external-control bridge in Node mode. A preload blocks child-process autolaunch APIs inside that bridge only. Transport does not discover applications or change ports automatically. The HTTP endpoint binds loopback and requires the generated key and extension origin. Browser DOM changes may require an extension update.

Run `node --test` for isolated synthetic tests. These never call live setup, login installation, application launch or real task queues.

Release `web-relay-20261204.2` uses `1.9.5-personal.dw-mcp.20261204.1` with 33 native MCP tools. DW presets, teams and relay remain available. The external dual-chat and writing-timer plugins are removed; app.asar bytes are unchanged. history-list-recovery remains; focus-mode and history-retention are optional.

Back up the old application and plugins before upgrading, then move the old dual-chat and writing-timer program directories out of the installation. Do not merge the old plugin directory into the new package. Preserve user history, timer data, models, approvals and manuscripts. Existing MCP.cmd paths can stay the same. Clients pointing directly to the old plugin mcp.cjs must switch to MCP.cmd or the native bridge. DEEPWRITE_DUAL_NATIVE_BRIDGE, list_conversations, read_conversation and dual-side routing are no longer used.

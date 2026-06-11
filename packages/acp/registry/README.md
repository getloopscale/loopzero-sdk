# ACP registry manifest

`agent.json` is the entry-point for the public Agent Client Protocol marketplace (Zed, Cursor, Claude Desktop, etc.).

## Install in Zed

1. Install the package (or use `npx`): `npm i -g @getloopscale/loopzero-acp` (optional — `npx` works too).
2. Copy this directory to `~/.config/zed/external_agents/loopzero-sdk/`:

```bash
mkdir -p ~/.config/zed/external_agents/loopzero-sdk
cp packages/acp/registry/* ~/.config/zed/external_agents/loopzero-sdk/
```

3. Edit `agent.json` to point `distribution.args.[--entry]` at your real entry file (the one that default-exports a `SDKAgent` or factory).
4. Restart Zed. Open the External Agents panel; `LoopZero SDK` should appear.

## Distribution

- `distribution.type: "command"` — the host spawns `npx loopzero-acp ...` per session.
- `${ZED_PROJECT_ROOT}` is interpolated by Zed before spawn.
- Per ADR D358, the standalone `npx loopzero-acp` is shipped from `@getloopscale/loopzero-acp/bin/loopzero-acp.mjs` so users don't have to install `@getloopscale/loopzero-cli`.

See `concepts/acp-server.mdx` for the full integration guide.

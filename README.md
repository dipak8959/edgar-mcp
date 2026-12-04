# edgar-mcp

MCP server giving Claude seamless access to SEC EDGAR: filings, filing text, and XBRL financial data.

## Tools
| Tool | Purpose |
|---|---|
| `search_company` | Ticker / name / CIK lookup |
| `list_filings` | Filings by form type (10-K, 10-Q, 8-K…) and date |
| `get_filing_text` | Filing as plain text, paged, with `search` to jump to e.g. "Item 7" |
| `get_financials` | Key annual/quarterly metrics (revenue, net income, EPS, assets, cash flow…) from XBRL |
| `get_concept` | Time series for any XBRL tag |
| `full_text_search` | EDGAR full-text search |

## Use as a claude.ai connector (remote)
GitHub only stores the code; a connector needs a running HTTPS endpoint. This repo includes a `Dockerfile` and `render.yaml`:
1. On [Render](https://render.com) (or Fly.io / Cloud Run / Railway): New → Blueprint → select this repo.
2. Set `EDGAR_USER_AGENT` to `Your Name you@example.com`. `MCP_PATH_TOKEN` is auto-generated and makes the URL unguessable.
3. In claude.ai: Settings → Connectors → Add custom connector → `https://<your-app>.onrender.com/<MCP_PATH_TOKEN>/mcp`.

Note: the endpoint has no OAuth; anyone with the URL can use it (it only proxies public SEC data). Keep the URL private.

## Install locally (Claude Code)
The SEC requires a contact in the User-Agent. Use your own name and email:

```bash
claude mcp add edgar -e EDGAR_USER_AGENT="Your Name you@example.com" -- npx -y github:dipak8959/edgar-mcp
```

Claude Desktop / other clients (`claude_desktop_config.json`):
```json
{ "mcpServers": { "edgar": {
  "command": "npx", "args": ["-y", "github:dipak8959/edgar-mcp"],
  "env": { "EDGAR_USER_AGENT": "Your Name you@example.com" } } } }
```

## Develop
`npm install && npm run build` (commit `dist/` so the GitHub install works without a build step). Requests are throttled to ~8/s and cached for 10 minutes.

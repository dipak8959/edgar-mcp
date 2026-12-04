#!/usr/bin/env node
// Remote MCP endpoint (Streamable HTTP, stateless) for use as a claude.ai custom connector.
import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.js";
const PORT = Number(process.env.PORT ?? 3000);
// Optional: serve the MCP endpoint at /<MCP_PATH_TOKEN>/mcp so the URL itself acts as a secret.
const TOKEN = process.env.MCP_PATH_TOKEN;
const ROUTE = TOKEN ? `/${TOKEN}/mcp` : "/mcp";
http.createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (path === "/health") {
        res.writeHead(200).end("ok");
        return;
    }
    if (path !== ROUTE) {
        res.writeHead(404).end("not found");
        return;
    }
    if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" }).end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));
        return;
    }
    let raw = "";
    for await (const c of req)
        raw += c;
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { transport.close(); server.close(); });
    try {
        await server.connect(transport);
        await transport.handleRequest(req, res, JSON.parse(raw));
    }
    catch (e) {
        if (!res.headersSent)
            res.writeHead(500).end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: String(e) }, id: null }));
    }
}).listen(PORT, () => console.error(`edgar-mcp listening on :${PORT}${ROUTE}`));

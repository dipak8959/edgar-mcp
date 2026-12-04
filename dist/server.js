import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { fetchJson, fetchText, htmlToText, listFilings, resolveCik, searchCompanies } from "./edgar.js";
export function createServer() {
    const server = new McpServer({ name: "edgar-mcp", version: "1.0.0" });
    const ok = (data) => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
    const wrap = (fn) => async (a) => {
        try {
            return ok(await fn(a));
        }
        catch (e) {
            return { isError: true, content: [{ type: "text", text: String(e.message ?? e) }] };
        }
    };
    const company = z.string().describe("Ticker (AAPL), company name, or CIK");
    server.registerTool("search_company", {
        description: "Find SEC registrants by ticker, name, or CIK. Returns CIK, ticker, name.",
        inputSchema: { query: z.string(), limit: z.number().int().min(1).max(25).default(10) },
    }, wrap(async ({ query, limit }) => searchCompanies(query, limit)));
    server.registerTool("list_filings", {
        description: "List recent EDGAR filings for a company, optionally filtered by form type (10-K, 10-Q, 8-K, 20-F, DEF 14A...) and a start date. Returns accession numbers and document URLs.",
        inputSchema: {
            company,
            forms: z.array(z.string()).optional().describe("e.g. ['10-K','10-Q']"),
            since: z.string().optional().describe("YYYY-MM-DD; earliest filing date"),
            limit: z.number().int().min(1).max(100).default(10),
        },
    }, wrap(async ({ company, forms, since, limit }) => {
        const { cik, name } = await resolveCik(company);
        const r = await listFilings(cik, { forms, since, limit });
        return { cik, ...r };
    }));
    server.registerTool("get_filing_text", {
        description: "Fetch a filing's main document as plain text (paged). Identify it by accession_number, or by form to get the latest of that type (e.g. latest 10-K). Use offset to page through long filings; use search to jump to a section.",
        inputSchema: {
            company,
            accession_number: z.string().optional(),
            form: z.string().default("10-K").describe("Used when accession_number is omitted"),
            search: z.string().optional().describe("Case-insensitive text to locate, e.g. 'Item 7. Management' or 'Risk Factors'; returns text starting at the first match after offset"),
            offset: z.number().int().min(0).default(0),
            max_chars: z.number().int().min(1000).max(100000).default(30000),
        },
    }, wrap(async ({ company, accession_number, form, search, offset, max_chars }) => {
        const { cik } = await resolveCik(company);
        const { filings } = await listFilings(cik, { forms: accession_number ? undefined : [form], limit: accession_number ? 1000 : 1 });
        const f = accession_number ? filings.find((x) => x.accessionNumber === accession_number) : filings[0];
        if (!f)
            throw new Error("Filing not found");
        const raw = await fetchText(f.url);
        const text = /\.(htm|html|xml)$/i.test(f.primaryDocument) ? htmlToText(raw) : raw;
        let start = offset;
        if (search) {
            const i = text.toLowerCase().indexOf(search.toLowerCase(), offset);
            if (i < 0)
                throw new Error(`"${search}" not found after offset ${offset} (document length ${text.length})`);
            start = i;
        }
        const chunk = text.slice(start, start + max_chars);
        return `# ${f.form} ${f.accessionNumber} filed ${f.filingDate} (period ${f.reportDate})\n# ${f.url}\n# chars ${start}-${start + chunk.length} of ${text.length}${start + chunk.length < text.length ? ` — next offset ${start + chunk.length}` : " (end)"}\n\n${chunk}`;
    }));
    const KEY_CONCEPTS = {
        Revenue: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet"],
        CostOfRevenue: ["CostOfRevenue", "CostOfGoodsAndServicesSold"],
        GrossProfit: ["GrossProfit"],
        OperatingIncome: ["OperatingIncomeLoss"],
        NetIncome: ["NetIncomeLoss"],
        EPSDiluted: ["EarningsPerShareDiluted"],
        Assets: ["Assets"],
        Liabilities: ["Liabilities"],
        StockholdersEquity: ["StockholdersEquity"],
        Cash: ["CashAndCashEquivalentsAtCarryingValue"],
        LongTermDebt: ["LongTermDebtNoncurrent", "LongTermDebt"],
        OperatingCashFlow: ["NetCashProvidedByUsedInOperatingActivities"],
        CapEx: ["PaymentsToAcquirePropertyPlantAndEquipment"],
        SharesOutstanding: ["EntityCommonStockSharesOutstanding", "WeightedAverageNumberOfDilutedSharesOutstanding"],
    };
    function pick(facts, tags, period, n) {
        for (const tag of tags) {
            for (const ns of ["us-gaap", "dei", "ifrs-full"]) {
                const node = facts?.[ns]?.[tag];
                if (!node)
                    continue;
                const units = Object.keys(node.units);
                const unit = units.includes("USD") ? "USD" : units.includes("USD/shares") ? "USD/shares" : units[0];
                let rows = node.units[unit];
                rows = rows.filter((r) => (period === "annual" ? r.fp === "FY" && /^10-K|^20-F|^40-F/.test(r.form) : /^Q[1-3]$/.test(r.fp) && /^10-Q/.test(r.form)));
                // duration facts: keep ~full-year / ~quarter spans only
                rows = rows.filter((r) => {
                    if (!r.start)
                        return true;
                    const days = (Date.parse(r.end) - Date.parse(r.start)) / 864e5;
                    return period === "annual" ? days > 340 : days > 70 && days < 110;
                });
                // latest filing wins per period end
                const byEnd = new Map();
                for (const r of rows) {
                    const p = byEnd.get(r.end);
                    if (!p || r.filed > p.filed)
                        byEnd.set(r.end, r);
                }
                const out = [...byEnd.values()].sort((a, b) => b.end.localeCompare(a.end)).slice(0, n);
                if (out.length)
                    return { tag, unit, values: out.map((r) => ({ period_end: r.end, value: r.val, fy: r.fy, fp: r.fp, form: r.form, filed: r.filed, accession: r.accn })) };
            }
        }
        return null;
    }
    server.registerTool("get_financials", {
        description: "Key XBRL financial metrics (revenue, net income, EPS, assets, cash flow, etc.) for annual or quarterly periods, straight from SEC structured data. Best starting point for financial report generation; use get_concept for any other tag.",
        inputSchema: {
            company,
            period: z.enum(["annual", "quarterly"]).default("annual"),
            periods: z.number().int().min(1).max(20).default(5),
            metrics: z.array(z.string()).optional().describe(`Subset of: ${Object.keys(KEY_CONCEPTS).join(", ")}`),
        },
    }, wrap(async ({ company, period, periods, metrics }) => {
        const { cik } = await resolveCik(company);
        const cf = await fetchJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`);
        const result = {};
        for (const [name, tags] of Object.entries(KEY_CONCEPTS)) {
            if (metrics && !metrics.includes(name))
                continue;
            result[name] = pick(cf.facts, tags, period, periods);
        }
        return { company: cf.entityName, cik, period, metrics: result };
    }));
    server.registerTool("get_concept", {
        description: "Full time series for any XBRL tag (e.g. us-gaap/ResearchAndDevelopmentExpense) for a company, including units and the filing each value came from.",
        inputSchema: {
            company,
            tag: z.string().describe("XBRL tag name, e.g. AccountsReceivableNetCurrent"),
            taxonomy: z.string().default("us-gaap"),
            limit: z.number().int().min(1).max(200).default(40).describe("Most recent N data points"),
        },
    }, wrap(async ({ company, tag, taxonomy, limit }) => {
        const { cik } = await resolveCik(company);
        const d = await fetchJson(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/${taxonomy}/${tag}.json`);
        const units = {};
        for (const [u, rows] of Object.entries(d.units))
            units[u] = rows.sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed)).slice(0, limit);
        return { entity: d.entityName, tag: d.tag, label: d.label, description: d.description, units };
    }));
    server.registerTool("full_text_search", {
        description: "EDGAR full-text search across filings (2001+). Returns matching filings with company, form, date and URL.",
        inputSchema: {
            query: z.string().describe('Search terms; use quotes for exact phrases'),
            forms: z.array(z.string()).optional(),
            start_date: z.string().optional().describe("YYYY-MM-DD"),
            end_date: z.string().optional().describe("YYYY-MM-DD"),
            limit: z.number().int().min(1).max(50).default(10),
        },
    }, wrap(async ({ query, forms, start_date, end_date, limit }) => {
        const p = new URLSearchParams({ q: query });
        if (forms?.length)
            p.set("forms", forms.join(","));
        if (start_date || end_date) {
            p.set("dateRange", "custom");
            if (start_date)
                p.set("startdt", start_date);
            if (end_date)
                p.set("enddt", end_date);
        }
        const d = await fetchJson(`https://efts.sec.gov/LATEST/search-index?${p}`);
        return {
            total: d.hits?.total?.value,
            hits: (d.hits?.hits ?? []).slice(0, limit).map((h) => {
                const [acc, file] = h._id.split(":");
                const cik = Number(h._source.ciks?.[0]);
                return { company: h._source.display_names?.[0], form: h._source.form, filed: h._source.file_date, period: h._source.period_ending,
                    url: `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, "")}/${file}` };
            }),
        };
    }));
    return server;
}

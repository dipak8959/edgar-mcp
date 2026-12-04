// Thin SEC EDGAR client: rate limiting (SEC allows 10 req/s), caching, retries.

const UA = process.env.EDGAR_USER_AGENT;

export function userAgent(): string {
  if (!UA || !UA.includes("@")) {
    throw new Error(
      "Set EDGAR_USER_AGENT to 'Your Name your@email.com' — the SEC requires a contact in the User-Agent."
    );
  }
  return UA;
}

let lastRequest = 0;
const MIN_GAP_MS = 120; // ~8 req/s, under the SEC limit of 10
const cache = new Map<string, { at: number; body: string }>();
const TTL_MS = 10 * 60 * 1000;

async function throttle() {
  const wait = lastRequest + MIN_GAP_MS - Date.now();
  lastRequest = Math.max(Date.now(), lastRequest + MIN_GAP_MS);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

export async function fetchText(url: string): Promise<string> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.body;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    await throttle();
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": userAgent(), "Accept-Encoding": "gzip, deflate" },
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`SEC returned ${res.status} for ${url}`);
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`SEC returned ${res.status} for ${url}`);
      const body = await res.text();
      cache.set(url, { at: Date.now(), body });
      return body;
    } catch (e) {
      lastErr = e;
      if (String(e).includes("EDGAR_USER_AGENT")) throw e;
    }
  }
  throw lastErr;
}

export async function fetchJson<T = any>(url: string): Promise<T> {
  return JSON.parse(await fetchText(url)) as T;
}

export const pad10 = (cik: string | number) => String(cik).replace(/\D/g, "").padStart(10, "0");

interface TickerRow { cik_str: number; ticker: string; title: string }

export async function searchCompanies(query: string, limit = 10) {
  const data = await fetchJson<Record<string, TickerRow>>("https://www.sec.gov/files/company_tickers.json");
  const q = query.trim().toLowerCase();
  const rows = Object.values(data);
  const score = (r: TickerRow) => {
    const t = r.ticker.toLowerCase(), n = r.title.toLowerCase();
    if (t === q) return 0;
    if (String(r.cik_str) === q.replace(/^0+/, "")) return 0;
    if (n === q) return 1;
    if (n.startsWith(q)) return 2;
    if (n.includes(q) || t.startsWith(q)) return 3;
    return 99;
  };
  return rows
    .map((r) => ({ r, s: score(r) }))
    .filter((x) => x.s < 99)
    .sort((a, b) => a.s - b.s)
    .slice(0, limit)
    .map(({ r }) => ({ cik: pad10(r.cik_str), ticker: r.ticker, name: r.title }));
}

/** Accepts a ticker, CIK, or company name; returns the best-matching CIK (10 digits). */
export async function resolveCik(id: string): Promise<{ cik: string; ticker?: string; name?: string }> {
  if (/^\d+$/.test(id.trim())) return { cik: pad10(id) };
  const m = await searchCompanies(id, 1);
  if (!m.length) throw new Error(`No SEC registrant found for "${id}"`);
  return m[0];
}

export interface Filing {
  accessionNumber: string; form: string; filingDate: string; reportDate: string;
  primaryDocument: string; description: string; url: string; indexUrl: string;
}

export async function listFilings(cik: string, opts: { forms?: string[]; limit?: number; since?: string } = {}) {
  const sub = await fetchJson<any>(`https://data.sec.gov/submissions/CIK${cik}.json`);
  const toRows = (r: any): Filing[] =>
    (r.accessionNumber ?? []).map((acc: string, i: number) => {
      const nodash = acc.replace(/-/g, "");
      const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${nodash}`;
      return {
        accessionNumber: acc, form: r.form[i], filingDate: r.filingDate[i], reportDate: r.reportDate[i],
        primaryDocument: r.primaryDocument[i], description: r.primaryDocDescription?.[i] ?? "",
        url: `${base}/${r.primaryDocument[i]}`, indexUrl: `${base}/${acc}-index.htm`,
      };
    });
  let all = toRows(sub.filings.recent);
  const wantOlder = opts.since && all.length && all[all.length - 1].filingDate > opts.since;
  if (wantOlder) {
    for (const f of sub.filings.files ?? []) {
      all = all.concat(toRows(await fetchJson(`https://data.sec.gov/submissions/${f.name}`)));
    }
  }
  if (opts.forms?.length) {
    const set = new Set(opts.forms.map((f) => f.toUpperCase()));
    all = all.filter((f) => set.has(f.form.toUpperCase()));
  }
  if (opts.since) all = all.filter((f) => f.filingDate >= opts.since!);
  return { company: sub.name as string, tickers: sub.tickers as string[], fiscalYearEnd: sub.fiscalYearEnd as string, filings: all.slice(0, opts.limit ?? 10) };
}

export function htmlToText(html: string): string {
  const entities: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#160": " ", "#8217": "'", "#8220": '"', "#8221": '"', "#8212": "—", "#8211": "–" };
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, "")
    .replace(/<\/(tr)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<\/(p|div|h[1-6]|li|br)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#?\w+);/g, (m, e) => entities[e] ?? m)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/(\| ?)+\n/g, "\n")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

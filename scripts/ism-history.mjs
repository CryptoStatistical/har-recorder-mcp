#!/usr/bin/env node
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const API = "https://api.tradingeconomics.com";
const MAC_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";

const sectors = {
  manufacturing: [
    ["PMI", "business-confidence"], ["New Orders"], ["Production"],
    ["Employment"], ["Supplier Deliveries"], ["Inventories"], ["Prices", "ism-manufacturing-prices"],
    ["New Export Orders"], ["Imports"], ["Backlog of Orders"], ["Customers' Inventories"],
  ],
  services: [
    ["PMI", "non-manufacturing-pmi"], ["Business Activity", "ism-non-manufacturing-business-activity"],
    ["New Orders"], ["Employment"], ["Supplier Deliveries"], ["Inventories"], ["Prices"],
    ["Backlog of Orders"], ["New Export Orders"], ["Imports"], ["Inventory Sentiment"],
  ],
};

function normalize(value) {
  return String(value ?? "").toLowerCase().replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/^united states /, "").replace(/^ism non manufacturing /, "ism services ");
}

const series = Object.entries(sectors).flatMap(([sector, indices]) =>
  indices.map(([name, slug]) => ({
    column: `${sector}_${normalize(name).replaceAll(" ", "_")}`,
    name: normalize(`ISM ${sector} ${name}`),
    slug,
  })),
);

function monthsThrough(through, years) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(through) || Number(through.slice(0, 4)) < 1000) {
    throw new Error("--through must be YYYY-MM.");
  }
  if (!Number.isInteger(years) || years < 1 || years > 10) {
    throw new Error("--years must be an integer from 1 to 10.");
  }
  const [year, month] = through.split("-").map(Number);
  return Array.from({ length: years * 12 }, (_, i) =>
    new Date(Date.UTC(year, month - years * 12 + i, 1)).toISOString().slice(0, 7),
  );
}

function resolveTicker(catalog, target) {
  const candidates = catalog.filter(row => {
    if (normalize(row.Country) !== normalize("United States") ||
        !normalize(row.Source).includes("institute for supply management") ||
        normalize(row.Frequency) !== "monthly" || !row.HistoricalDataSymbol) {
      return false;
    }
    const labels = [row.Title, row.Category].map(normalize);
    if (labels.includes(target.name)) return true;
    if (target.column === "manufacturing_prices" && labels.includes("ism manufacturing prices paid")) return true;
    return target.slug !== undefined && row.URL === `/united-states/${target.slug}`;
  });
  const tickers = [...new Set(candidates.map(row => row.HistoricalDataSymbol))];
  if (tickers.length > 1) return { status: "ambiguous", tickers };
  if (tickers.length === 0) return { status: "not_in_catalog" };
  return { ticker: tickers[0] };
}

// request() is the JSON transport. Keeping it separate makes parsing and
// coverage checks testable locally without credentials or network requests.
export async function collectIsmHistory(request, { through, years = 10 }) {
  const months = monthsThrough(through, years);
  const from = months[0];
  const catalog = await request("/country/united%20states");
  const coverage = {};
  const observations = new Map(months.map(month => [month, {}]));

  for (const target of series) {
    const match = resolveTicker(catalog, target);
    if (!match.ticker) {
      coverage[target.column] = match;
      continue;
    }
    const { ticker } = match;
    const points = await request(`/historical/ticker/${encodeURIComponent(ticker)}/${from}-01`);
    const values = new Map();
    for (const point of points) {
      if (normalize(point.Country) !== "" && normalize(point.Country) !== normalize("United States")) continue;
      if (point.HistoricalDataSymbol && point.HistoricalDataSymbol !== ticker) continue;
      if (point.Frequency && normalize(point.Frequency) !== "monthly") continue;
      const month = /^(\d{4}-(?:0[1-9]|1[0-2]))-\d{2}/.exec(point.DateTime ?? "")?.[1];
      const rawValue = point.Value ?? point.Close;
      if (!observations.has(month) || rawValue == null || String(rawValue).trim() === "") continue;
      const value = Number(rawValue);
      if (!Number.isFinite(value) || value < 0 || value > 100) continue;
      const updated = String(point.LastUpdate ?? "");
      const previous = values.get(month);
      if (!previous || updated > previous.updated) values.set(month, { value, updated });
      else if (updated === previous.updated && value !== previous.value) {
        throw new Error(`Conflicting observations for ${target.column} in ${month}.`);
      }
    }
    for (const [month, { value }] of values) observations.get(month)[target.column] = value;
    const available = months.filter(month => values.has(month));
    coverage[target.column] = {
      status: !available.length ? "no_data" : available.length === months.length ? "complete" : "partial",
      ticker,
      months: available.length,
      first: available[0] ?? null,
      last: available.at(-1) ?? null,
      missingMonths: months.filter(month => !values.has(month)),
    };
  }

  const columns = series.map(target => target.column);
  const csv = [
    ["month", ...columns].join(","),
    ...months.map(month => [month, ...columns.map(column => observations.get(month)[column] ?? "")].join(",")),
  ].join("\n") + "\n";
  return { csv, coverage, from, through, expectedMonths: months.length };
}

function apiTransport(key, userAgent) {
  let lastStarted = 0;
  return async function request(path) {
    await delay(Math.max(0, 250 - (Date.now() - lastStarted)));
    lastStarted = Date.now();
    const response = await fetch(`${API}${path}?f=json`, {
      headers: { Accept: "application/json", Authorization: key, "User-Agent": userAgent },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new Error(`Trading Economics HTTP ${response.status} for ${path}. Check API access and limits.`);
    }
    const rows = await response.json().catch(() => null);
    if (!Array.isArray(rows)) throw new Error(`Expected a Trading Economics JSON array for ${path}.`);
    return rows;
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      years: { type: "string", default: "10" },
      through: { type: "string" },
      "user-agent": { type: "string", default: MAC_USER_AGENT },
    },
  });
  if (values.help) {
    console.log("Usage: node scripts/ism-history.mjs [--years 1..10] [--through YYYY-MM] [--user-agent STRING]");
    console.log("Requires TRADING_ECONOMICS_API_KEY. CSV to stdout, coverage JSON to stderr.");
    console.log("Exit codes: 0 complete, 2 partial, 1 error or no data.");
    return;
  }
  const now = new Date();
  const through = values.through ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString().slice(0, 7);
  const years = Number(values.years);
  monthsThrough(through, years);
  const key = process.env.TRADING_ECONOMICS_API_KEY?.trim();
  if (!key) throw new Error("Set TRADING_ECONOMICS_API_KEY to your Trading Economics API key.");

  const { csv, ...report } = await collectIsmHistory(apiTransport(key, values["user-agent"]), { through, years });
  console.error(JSON.stringify(report, null, 2));
  const results = Object.values(report.coverage);
  if (!results.some(result => result.months > 0)) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(csv);
  if (results.some(result => result.status !== "complete")) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { unzipSync } from "node:zlib";

const SITE = "https://tradingeconomics.com";
const CHART_SITE = "https://charts-api.tradingeconomics.com";
const SOURCE = "Institute for Supply Management";
const targets = {
  manufacturing: {
    pmi: ["business-confidence", "napmpmi"],
    new_orders: ["ism-manufacturing-new-orders", "usaimno"],
    production: ["ism-manufacturing-production", "usaimprod"],
    employment: ["ism-manufacturing-employment", "usaime"],
    supplier_deliveries: ["ism-manufacturing-supplier-deliveries", "usaimsd"],
    inventories: ["ism-manufacturing-inventories", "usaimi"],
    prices: ["ism-manufacturing-prices", "usaimp"],
    new_export_orders: null,
    imports: null,
    backlog_of_orders: ["ism-manufacturing-backlog-of-orders", "usaimboo"],
    customers_inventories: null,
  },
  services: {
    pmi: ["non-manufacturing-pmi", "unitedstanonmanpmi"],
    business_activity: ["ism-non-manufacturing-business-activity", "usainmba"],
    new_orders: ["ism-non-manufacturing-new-orders", "usainmno"],
    employment: ["ism-non-manufacturing-employment", "usainme"],
    supplier_deliveries: null,
    inventories: null,
    prices: ["ism-non-manufacturing-prices", "usainmp"],
    backlog_of_orders: null,
    new_export_orders: null,
    imports: null,
    inventory_sentiment: null,
  },
};

function isChartResponse(url, symbol) {
  const parsed = new URL(url);
  return parsed.origin === CHART_SITE && parsed.pathname === `/economics/${symbol}` &&
    parsed.searchParams.get("span") === "10y";
}

function decodeSeries(html, body, symbol) {
  const keyText = /\bTEObfuscationkey\s*=\s*(["'])([^"']+)\1/.exec(html)?.[2];
  if (!keyText) throw new Error("Missing public chart configuration.");
  const key = Buffer.from(keyText);
  const encoded = Buffer.from(JSON.parse(body), "base64");
  const compressed = encoded.map((byte, i) => byte ^ key[i % key.length]);
  const [chart] = JSON.parse(unzipSync(compressed, { maxOutputLength: 5_000_000 }).toString());
  const series = chart?.series?.map(({ serie }) => serie)
    .find(serie => serie.s?.toLowerCase() === `${symbol}:te`);
  if (chart?.span !== "10y" || series?.source !== SOURCE ||
      series?.country !== "United States" || series?.frequency?.toLowerCase() !== "monthly") {
    throw new Error("Response is not the expected monthly ISM series.");
  }
  const values = new Map();
  for (const [value, epoch, , reference] of series.data) {
    if (value == null) continue;
    const date = new Date(epoch * 1000).toISOString().slice(0, 10);
    if (reference !== date || !Number.isFinite(value) || value < 0 || value > 100) {
      throw new Error("Invalid observation in chart data.");
    }
    const month = date.slice(0, 7);
    if (values.has(month) && values.get(month) !== value) {
      throw new Error(`Conflicting observations for ${month}.`);
    }
    values.set(month, value);
  }
  return [...values].sort(([a], [b]) => a.localeCompare(b))
    .map(([month, value]) => ({ month, value }));
}

function harReader(entries) {
  const body = entry => {
    const content = entry.response.content;
    return content.encoding === "base64" ? Buffer.from(content.text, "base64").toString() : content.text;
  };
  return async (url, symbol) => {
    const page = entries.find(e => e.request.url === url && e.response.status === 200 && e.response.content.text);
    const chart = entries.find(e => isChartResponse(e.request.url, symbol) &&
      e.response.status === 200 && e.response.content.text);
    return page && chart ? { html: body(page), chart: body(chart) } : null;
  };
}

function browserReader(page) {
  return async (url, symbol) => {
    const document = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
    if (!document?.ok()) throw new Error(`Page HTTP ${document?.status() ?? "unknown"}.`);
    const html = await document.text();
    if (!/\bTEObfuscationkey\s*=/.test(html)) throw new Error("Missing public chart configuration.");
    const range = page.getByRole("link", { name: "10Y", exact: true });
    await range.waitFor({ timeout: 12_000 });
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "GET" && isChartResponse(r.url(), symbol),
        { timeout: 15_000 }),
      range.click({ timeout: 10_000 }),
    ]);
    if (!response.ok()) throw new Error(`Chart HTTP ${response.status()}.`);
    return { html, chart: await response.text() };
  };
}

async function collect(read) {
  const report = { publisher: "Trading Economics", source: SOURCE, span: "10y", series: {} };
  for (const [sector, group] of Object.entries(targets)) {
    for (const [name, target] of Object.entries(group)) {
      const id = `${sector}_${name}`;
      if (!target) {
        report.series[id] = { status: "public_chart_not_found" };
        continue;
      }
      const [slug, symbol] = target;
      const url = `${SITE}/united-states/${slug}`;
      try {
        const result = await read(url, symbol);
        if (!result) {
          report.series[id] = { status: "not_in_har", url, symbol };
          continue;
        }
        const observations = decodeSeries(result.html, result.chart, symbol);
        const latest = observations.at(-1)?.month;
        const [year, month] = (latest ?? "").split("-").map(Number);
        const months = latest ? Array.from({ length: 120 }, (_, i) =>
          new Date(Date.UTC(year, month - 120 + i, 1)).toISOString().slice(0, 7)) : [];
        const found = new Set(observations.map(row => row.month));
        const missingMonths = months.filter(date => !found.has(date));
        report.series[id] = {
          status: latest && !missingMonths.length ? "complete" : "partial",
          url, symbol, count: observations.length, missingMonths, observations,
        };
      } catch (error) {
        report.series[id] = { status: "error", url, symbol, message: String(error.message).split("\n")[0] };
      }
    }
  }
  return report;
}

async function main() {
  const { values } = parseArgs({
    options: { har: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log("Usage: node scripts/ism-public-charts.mjs [--har /path/to/session.har]");
    console.log("Without --har opens public 10Y charts in Google Chrome. Writes JSON to stdout.");
    return;
  }
  let report;
  if (values.har) {
    const { log } = JSON.parse(await readFile(values.har, "utf8"));
    report = await collect(harReader(log.entries));
  } else {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ channel: "chrome", headless: false });
    try {
      const context = await browser.newContext();
      report = await collect(browserReader(await context.newPage()));
    } finally {
      await browser.close();
    }
  }
  console.log(JSON.stringify(report, null, 2));
  const series = Object.values(report.series);
  process.exitCode = series.every(row => row.status === "complete") ? 0
    : series.some(row => row.count > 0) ? 2 : 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

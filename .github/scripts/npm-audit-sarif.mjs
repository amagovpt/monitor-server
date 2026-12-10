// Turns `npm audit --json` into SARIF. Fails on high/critical advisories,
// except the accepted ones below, which are reported as warnings.
// Usage: node npm-audit-sarif.mjs <audit.json> <output.sarif>
import { readFileSync, writeFileSync } from 'node:fs';

// Waiting for the puppeteer 22 -> 26 and faker 8 -> 10 major upgrades
const ACCEPTED = new Set([
  'GHSA-c475-qrg2-pj4r', // basic-ftp (puppeteer)
  'GHSA-5pm8-86m8-9m6r', // basic-ftp (puppeteer)
  'GHSA-r4jh-29pc-gfqr', // basic-ftp (puppeteer)
  'GHSA-jmr9-qjv8-65gv', // extract-zip (puppeteer)
  'GHSA-7pqw-9j4j-h8q3', // extract-zip (puppeteer)
  'GHSA-mrhx-c7xc-m3w5', // zod (puppeteer > chromium-bidi)
  'GHSA-qxc2-j82w-r537', // @faker-js/faker (tests only)
]);

const [input, output] = process.argv.slice(2);
const report = JSON.parse(readFileSync(input, 'utf8'));
if (!report.vulnerabilities) {
  console.error('::error::npm audit did not return a report');
  process.exit(1);
}

const advisories = new Map();
for (const vulnerability of Object.values(report.vulnerabilities)) {
  for (const via of vulnerability.via) {
    if (typeof via === 'object' && ['high', 'critical'].includes(via.severity)) {
      advisories.set(via.url.split('/').pop(), via);
    }
  }
}

const rules = [];
const results = [];
let blocking = 0;

for (const [id, advisory] of advisories) {
  const level = ACCEPTED.has(id) ? 'warning' : 'error';
  const message = `${advisory.name} (${advisory.severity}): ${advisory.title}`;
  if (level === 'error') blocking++;

  console.log(`::${level}::${message} ${advisory.url}`);
  rules.push({ id, shortDescription: { text: message }, helpUri: advisory.url });
  results.push({
    ruleId: id,
    level,
    message: { text: message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: 'package.json' },
          region: { startLine: 1 },
        },
      },
    ],
  });
}

writeFileSync(
  output,
  JSON.stringify({
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [{ tool: { driver: { name: 'npm-audit', rules } }, results }],
  }),
);

console.log(`Blocking: ${blocking}. Accepted as warning: ${results.length - blocking}.`);
process.exit(blocking > 0 ? 1 : 0);

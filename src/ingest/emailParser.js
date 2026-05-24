/**
 * Reads daily Foreclosure.com email alerts via IMAP.
 * Foreclosure.com sends HTML emails with property listings.
 * We parse them and return normalized raw lead objects.
 */
require('dotenv').config();
const Imap = require('imap');
const { simpleParser } = require('mailparser');
const cheerio = require('cheerio');
const { generateSourceId } = require('../enrich/addressNormalizer');

const TARGET_COUNTIES = new Set([
  'st. louis city', 'st. louis county', 'saint louis city', 'saint louis county',
  'st. charles county', 'saint charles county',
]);

function createImapConnection() {
  return new Imap({
    user:     process.env.FORECLOSURE_EMAIL_USER,
    password: process.env.FORECLOSURE_EMAIL_PASS,
    host:     process.env.FORECLOSURE_EMAIL_HOST || 'imap.gmail.com',
    port:     Number(process.env.FORECLOSURE_EMAIL_PORT || 993),
    tls:      true,
    tlsOptions: { rejectUnauthorized: false },
  });
}

function parseLeadsFromHtml(html, subject = '') {
  const $ = cheerio.load(html);
  const leads = [];

  // Detect lead type from subject line
  const subjectLower = subject.toLowerCase();
  let defaultLeadType = 'pre_foreclosure';
  if (subjectLower.includes('short sale')) defaultLeadType = 'short_sale';

  // Foreclosure.com emails use table-based layouts with property cards.
  // Primary pattern: rows/divs containing "Address", "Filing Date", etc.
  // We also support a simpler key-value block pattern.

  const propertyBlocks = [];

  // Pattern 1: each property in a <table> with labeled rows
  $('table').each((_, table) => {
    const text = $(table).text();
    if (!/filing date|lis pendens|notice of default|short sale/i.test(text)) return;
    if (!/[0-9]+ .+(?:st|ave|rd|blvd|dr|ln|ct|pl|way)/i.test(text)) return;
    propertyBlocks.push($(table).html());
  });

  // Pattern 2: property divs
  if (propertyBlocks.length === 0) {
    $('[class*="property"], [class*="listing"], [class*="lead"]').each((_, el) => {
      propertyBlocks.push($(el).html());
    });
  }

  // Pattern 3: fallback – treat the whole email as one block
  if (propertyBlocks.length === 0) propertyBlocks.push(html);

  for (const block of propertyBlocks) {
    const lead = extractLeadFromBlock(block, defaultLeadType, $);
    if (lead) leads.push(lead);
  }

  // Deduplicate within email by raw address
  const seen = new Set();
  return leads.filter(l => {
    if (seen.has(l.address_raw)) return false;
    seen.add(l.address_raw);
    return true;
  });
}

function extractLeadFromBlock(blockHtml, defaultLeadType, $outer) {
  const $ = cheerio.load(blockHtml);
  const text = $.text().replace(/\s+/g, ' ');

  // Extract address (number + street name)
  const addrMatch = text.match(/(\d+\s+[A-Za-z0-9 .,#-]{5,60}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Place|Pl|Way|Pkwy|Highway|Hwy)[.,]?\s*(?:#\s*\d+)?)/i);
  if (!addrMatch) return null;

  const address_raw = addrMatch[1].trim().replace(/,\s*$/, '');

  // Extract city/state/zip
  const cityStateZipMatch = text.match(/([A-Za-z\s.]+),\s*(MO|Missouri)\s+(\d{5})/i);
  const city  = cityStateZipMatch ? cityStateZipMatch[1].trim() : '';
  const state = 'MO';
  const zip   = cityStateZipMatch ? cityStateZipMatch[3] : '';

  // County
  const countyMatch = text.match(/(St\.?\s*(?:Louis|Charles)\s*(?:City|County)?|Saint\s+(?:Louis|Charles)\s*(?:City|County)?)/i);
  let county = countyMatch ? normalizeCountyName(countyMatch[1]) : guessCountyFromCity(city);

  if (!county || !TARGET_COUNTIES.has(county.toLowerCase())) return null;

  // Filing date
  const dateMatch = text.match(/(?:filing date|filed|date filed)[:\s]+(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i)
    || text.match(/(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/);
  const filing_date = dateMatch ? normalizeDate(dateMatch[1]) : null;

  // Lead type
  let lead_type = defaultLeadType;
  if (/short sale/i.test(text)) lead_type = 'short_sale';
  else if (/pre.?foreclosure|lis pendens|notice of default/i.test(text)) lead_type = 'pre_foreclosure';

  // Filing type
  const filingTypeMatch = text.match(/(Lis Pendens|Notice of Default|Notice of Sale|Foreclosure Complaint|Short Sale)/i);
  const filing_type = filingTypeMatch ? filingTypeMatch[1] : null;

  // Assessed value
  const valueMatch = text.match(/(?:assessed value|asking price|list price)[:\s$]*([0-9,]+)/i);
  const assessed_value = valueMatch ? parseFloat(valueMatch[1].replace(/,/g, '')) : null;

  // Beds / baths / sqft
  const bedsMatch  = text.match(/(\d+)\s*(?:bd|bed|bedroom)/i);
  const bathsMatch = text.match(/(\d+(?:\.\d)?)\s*(?:ba|bath)/i);
  const sqftMatch  = text.match(/([\d,]+)\s*(?:sq\.?\s*ft|sqft)/i);

  const full_address = `${address_raw}, ${city}, ${state} ${zip}`.trim().replace(/\s+,/, ',');

  return {
    source_id:      generateSourceId(full_address),
    address_raw:    full_address,
    street:         address_raw,
    city,
    state,
    zip,
    county,
    lead_type,
    filing_date,
    filing_type,
    assessed_value,
    beds:  bedsMatch  ? parseInt(bedsMatch[1])        : null,
    baths: bathsMatch ? parseFloat(bathsMatch[1])     : null,
    sqft:  sqftMatch  ? parseInt(sqftMatch[1].replace(/,/g, '')) : null,
  };
}

function normalizeCountyName(raw) {
  const s = raw.trim().replace(/\s+/g, ' ');
  if (/st\.?\s*louis\s*city/i.test(s))    return 'St. Louis City';
  if (/st\.?\s*louis\s*county/i.test(s))  return 'St. Louis County';
  if (/st\.?\s*louis/i.test(s))           return 'St. Louis County'; // default to county
  if (/st\.?\s*charles/i.test(s))         return 'St. Charles County';
  return null;
}

function guessCountyFromCity(city) {
  if (!city) return null;
  const c = city.toLowerCase();
  const stlCity = ['st. louis', 'saint louis'];
  const stlCounty = ['clayton', 'chesterfield', 'kirkwood', 'webster groves', 'florissant',
                      'hazelwood', 'jennings', 'maplewood', 'creve coeur', 'ballwin',
                      'fenton', 'affton', 'crestwood', 'richmond heights', 'brentwood',
                      'ladue', 'des peres', 'glendale', 'sunset hills', 'manchester',
                      'ellisville', 'wildwood', 'valley park', 'eureka'];
  const stcCounty = ['st. charles', 'saint charles', 'o\'fallon', 'ofallon', 'wentzville',
                      'lake saint louis', 'lake st. louis', 'cottleville', 'st. peters',
                      'saint peters', 'weldon spring'];

  if (stlCity.some(x => c.includes(x)))     return 'St. Louis City';
  if (stlCounty.some(x => c.includes(x)))   return 'St. Louis County';
  if (stcCounty.some(x => c.includes(x)))   return 'St. Charles County';
  return null;
}

function normalizeDate(str) {
  const parts = str.split(/[\/\-]/);
  if (parts.length !== 3) return str;
  let [m, d, y] = parts;
  if (y.length === 2) y = '20' + y;
  return `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;
}

// ── Main export: fetch unread Foreclosure.com emails and return leads ────────

async function fetchEmailLeads() {
  const cfg = {
    user: process.env.FORECLOSURE_EMAIL_USER,
    pass: process.env.FORECLOSURE_EMAIL_PASS,
    host: process.env.FORECLOSURE_EMAIL_HOST,
    from: process.env.FORECLOSURE_EMAIL_FROM || 'foreclosure.com',
  };

  if (!cfg.user || !cfg.pass) {
    console.warn('[emailParser] FORECLOSURE_EMAIL_USER / PASS not configured – skipping email fetch');
    return [];
  }

  return new Promise((resolve, reject) => {
    const imap = createImapConnection();
    const allLeads = [];

    imap.once('ready', () => {
      imap.openBox(process.env.FORECLOSURE_EMAIL_MAILBOX || 'INBOX', false, (err, box) => {
        if (err) { imap.end(); return reject(err); }

        // Search for unread emails from Foreclosure.com sender
        imap.search(['UNSEEN', ['FROM', cfg.from]], (err, uids) => {
          if (err) { imap.end(); return reject(err); }
          if (!uids || !uids.length) { imap.end(); return resolve([]); }

          const fetch = imap.fetch(uids, { bodies: '' });
          const pending = [];

          fetch.on('message', (msg) => {
            const p = new Promise((res) => {
              let raw = '';
              msg.on('body', (stream) => {
                stream.on('data', d => { raw += d.toString(); });
                stream.once('end', () => {});
              });
              msg.once('end', async () => {
                try {
                  const parsed = await simpleParser(raw);
                  const subject = parsed.subject || '';
                  const html    = parsed.html || parsed.textAsHtml || '';
                  const leads   = parseLeadsFromHtml(html, subject);
                  allLeads.push(...leads);
                } catch (e) {
                  console.error('[emailParser] parse error:', e.message);
                }
                res();
              });
            });
            pending.push(p);
          });

          fetch.once('end', async () => {
            await Promise.all(pending);
            // Mark emails as read
            imap.addFlags(uids, ['\\Seen'], () => imap.end());
            resolve(allLeads);
          });

          fetch.once('error', (e) => { imap.end(); reject(e); });
        });
      });
    });

    imap.once('error', reject);
    imap.connect();
  });
}

module.exports = { fetchEmailLeads, parseLeadsFromHtml };

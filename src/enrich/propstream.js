/**
 * PropStream enrichment module.
 * Authenticates with PropStream, searches property by address, returns
 * owner info, phone numbers, valuation, and equity data.
 *
 * API docs: obtain at https://propstream.com → Account → API Access
 * Base URL: https://api.propstream.com/api/
 */
require('dotenv').config();
const axios = require('axios');

const BASE_URL = 'https://api.propstream.com/api';
let authToken  = null;
let tokenExpiry = 0;

async function getAuthToken() {
  if (authToken && Date.now() < tokenExpiry) return authToken;

  const user = process.env.PROPSTREAM_USERNAME;
  const pass = process.env.PROPSTREAM_PASSWORD;
  if (!user || !pass) throw new Error('PROPSTREAM_USERNAME / PROPSTREAM_PASSWORD not configured');

  const res = await axios.post(`${BASE_URL}/login`, { username: user, password: pass });
  authToken  = res.data.token || res.data.access_token;
  tokenExpiry = Date.now() + 50 * 60 * 1000; // refresh before 60-min expiry
  return authToken;
}

async function searchProperty({ street, city, state = 'MO', zip }) {
  const token = await getAuthToken();
  const res = await axios.post(
    `${BASE_URL}/property-details`,
    { address: street, city, state, zip },
    {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      timeout: 15000,
    }
  );
  return res.data;
}

function parsePhoneType(raw) {
  if (!raw) return 'unknown';
  const s = raw.toUpperCase();
  if (s.includes('MOBILE') || s.includes('CELL')) return 'mobile';
  if (s.includes('VOIP'))                           return 'voip';
  if (s.includes('LAND') || s.includes('HOME'))     return 'landline';
  return 'unknown';
}

function normalizePhone(raw) {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits;
  return null;
}

function extractEnrichment(data) {
  if (!data) return null;

  const owner  = data.ownerInfo  || data.owner  || {};
  const val    = data.valuation  || data.value  || {};
  const mort   = data.mortgage   || {};
  const phones = (data.phones || data.phoneNumbers || []).map(p => ({
    number: normalizePhone(p.phone || p.number || p.phoneNumber),
    type:   parsePhoneType(p.type || p.phoneType),
    dnc:    !!(p.doNotCall || p.dnc),
  })).filter(p => p.number);

  // Pick best phone: prefer mobile, non-DNC
  const sorted = [...phones].sort((a, b) => {
    const score = p => (p.type === 'mobile' ? 4 : p.type === 'voip' ? 2 : 1) - (p.dnc ? 10 : 0);
    return score(b) - score(a);
  });
  const primary = sorted[0] || null;

  const ownerName = [owner.ownerName || owner.firstName, owner.lastName]
    .filter(Boolean).join(' ').trim()
    || owner.name || null;

  const equityPct = val.equityPercent
    ?? (val.avm && mort.loanBalance
        ? Math.round(((val.avm - mort.loanBalance) / val.avm) * 100)
        : null);

  const ownerType = (data.ownerType || '').toUpperCase();
  const isAbsentee = ownerType === 'ABSENTEE' || ownerType === 'OUT_OF_STATE'
    || !!(data.absenteeOwner || data.isAbsenteeOwner);

  return {
    owner_name:            ownerName,
    owner_first_name:      owner.firstName || null,
    owner_last_name:       owner.lastName  || null,
    owner_mailing_address: owner.mailingAddress || owner.mailing_address || null,
    owner_mailing_city:    owner.mailingCity    || null,
    owner_mailing_state:   owner.mailingState   || null,
    owner_mailing_zip:     owner.mailingZip     || null,
    phones:                JSON.stringify(phones),
    primary_phone:         primary?.number  || null,
    primary_phone_type:    primary?.type    || null,
    dnc_status:            primary?.dnc ? 1 : 0,
    absentee_owner:        isAbsentee ? 1 : 0,
    estimated_value:       val.avm       || val.estimatedValue || null,
    loan_balance:          mort.loanBalance || null,
    equity_pct:            equityPct,
    motivation_tags:       JSON.stringify(data.tags || data.motivationTags || []),
    propstream_enriched:   1,
  };
}

async function enrichLead(lead) {
  if (!process.env.PROPSTREAM_USERNAME || !process.env.PROPSTREAM_PASSWORD) {
    console.warn(`[propstream] Credentials not configured – skipping lead ${lead.id}`);
    return null;
  }

  try {
    await new Promise(r => setTimeout(r, 1000)); // rate limit: 1 req/sec
    const data = await searchProperty({
      street: lead.street || lead.address_normalized,
      city:   lead.city,
      state:  lead.state || 'MO',
      zip:    lead.zip,
    });
    return extractEnrichment(data);
  } catch (err) {
    console.error(`[propstream] Error enriching lead ${lead.id}: ${err.message}`);
    return null;
  }
}

// Verify phone type via AbstractAPI (optional)
async function verifyPhoneType(phone) {
  const key = process.env.PHONE_VERIFY_API_KEY;
  if (!key || !phone) return null;
  try {
    const digits = phone.replace(/\D/g, '').slice(-10);
    const res = await axios.get(`https://phonevalidation.abstractapi.com/v1/`, {
      params: { api_key: key, phone: digits },
      timeout: 5000,
    });
    const type = (res.data?.type || '').toLowerCase();
    if (type.includes('mobile') || type.includes('cell'))    return 'mobile';
    if (type.includes('voip'))                               return 'voip';
    if (type.includes('landline') || type.includes('fixed')) return 'landline';
    return 'unknown';
  } catch {
    return null;
  }
}

module.exports = { enrichLead, verifyPhoneType, extractEnrichment };

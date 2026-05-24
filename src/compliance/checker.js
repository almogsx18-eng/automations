/**
 * Compliance checks run before any outreach attempt.
 * Checks (in order):
 *  1. Missing phone
 *  2. DNC flag from PropStream
 *  3. Internal opt-out list
 *  4. Federal DNC (via scrub.io if API key configured, else flags manual_review)
 *  5. Duplicate phone with recent outreach (< 90 days)
 *  6. 90-day re-contact rule on same lead
 *  7. Non-mobile phone (flags manual_review, not rejected)
 */
require('dotenv').config();
const axios = require('axios');
const { isOptedOut, recentOutreachCount } = require('../db/leads');

async function checkDncExternal(phone) {
  const key       = process.env.DNC_API_KEY;
  const companyId = process.env.DNC_COMPANY_ID;
  if (!key) return { checked: false };

  try {
    // scrub.io DNC check endpoint
    const digits = phone.replace(/\D/g, '').slice(-10);
    const res = await axios.get('https://api.scrub.io/v1/dnc', {
      params: { phone: digits, company_id: companyId },
      headers: { Authorization: `Bearer ${key}` },
      timeout: 5000,
    });
    return { checked: true, onDnc: !!(res.data?.on_dnc || res.data?.onDnc) };
  } catch (err) {
    console.warn(`[compliance] DNC API error: ${err.message}`);
    return { checked: false };
  }
}

function daysSince(isoString) {
  if (!isoString) return Infinity;
  return Math.floor((Date.now() - new Date(isoString).getTime()) / 86400000);
}

async function checkCompliance(lead) {
  const issues = [];
  const notes  = [];

  // 1. Missing phone
  if (!lead.primary_phone) {
    return { status: 'rejected', notes: 'No phone number available' };
  }

  // 2. DNC flag from PropStream
  if (lead.dnc_status) {
    return { status: 'rejected', notes: 'On DNC list per PropStream' };
  }

  // 3. Internal opt-out
  if (isOptedOut(lead.primary_phone)) {
    return { status: 'rejected', notes: 'Phone on internal opt-out list' };
  }

  // 4. Federal/external DNC
  const dncResult = await checkDncExternal(lead.primary_phone);
  if (dncResult.checked && dncResult.onDnc) {
    return { status: 'rejected', notes: 'On Federal DNC registry' };
  }
  if (!dncResult.checked) {
    issues.push('dnc_unverified');
    notes.push('DNC not verified – no DNC_API_KEY configured');
  }

  // 5. Duplicate phone with recent outreach on a different lead
  const recentCount = recentOutreachCount(lead.primary_phone, 90);
  if (recentCount > 0) {
    return {
      status: 'rejected',
      notes:  `Phone contacted on another lead within past 90 days (${recentCount} attempt(s))`,
    };
  }

  // 6. 90-day re-contact rule on this lead
  const daysSinceLast = daysSince(lead.last_outreach_at);
  if (daysSinceLast < 90) {
    return {
      status: 'rejected',
      notes:  `Last outreach was ${daysSinceLast} days ago (90-day rule)`,
    };
  }

  // 7. Non-mobile phone → manual review
  if (lead.primary_phone_type && lead.primary_phone_type !== 'mobile') {
    issues.push('non_mobile');
    notes.push(`Phone type is "${lead.primary_phone_type}" – confirm it's reachable via SMS`);
  }

  if (issues.includes('dnc_unverified') || issues.includes('non_mobile')) {
    return {
      status: 'manual_review',
      notes:  notes.join('; '),
    };
  }

  return { status: 'approved', notes: 'All compliance checks passed' };
}

function calculateLeadScore(lead) {
  let score = 0;

  // Equity (0–30)
  const eq = lead.equity_pct;
  if (eq != null) {
    if (eq >= 40)      score += 30;
    else if (eq >= 25) score += 20;
    else if (eq >= 10) score += 10;
    else               score += 3;
  }

  // Lead type (0–20)
  if (lead.lead_type === 'pre_foreclosure') score += 20;
  else if (lead.lead_type === 'short_sale') score += 15;

  // Absentee owner (0–25)
  if (lead.absentee_owner) score += 25;

  // Phone quality (0–15)
  if (lead.primary_phone_type === 'mobile')   score += 15;
  else if (lead.primary_phone_type === 'voip')score += 8;
  else if (lead.primary_phone)                score += 3;

  // Filing recency (0–10)
  const ageDays = daysSince(lead.filing_date);
  if (ageDays <= 14)       score += 10;
  else if (ageDays <= 30)  score += 7;
  else if (ageDays <= 60)  score += 3;

  return Math.min(score, 100);
}

module.exports = { checkCompliance, calculateLeadScore };

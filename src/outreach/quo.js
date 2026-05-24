/**
 * Quo (OpenPhone) outreach module.
 *
 * MVP behaviour (OUTREACH_AUTO_SEND=false, default):
 *   - Creates/updates a contact in Quo with property context
 *   - Logs the draft SMS message in the local outreach_log
 *   - Does NOT send automatically — agent sends from the Quo/OpenPhone UI
 *
 * Auto-send mode (OUTREACH_AUTO_SEND=true):
 *   - Sends the SMS immediately via the OpenPhone REST API
 */
require('dotenv').config();
const axios = require('axios');
const { updateLead, logOutreach } = require('../db/leads');

const BASE_URL = 'https://api.openphone.com/v1';

function quoHeaders() {
  const key = process.env.QUO_API_KEY;
  if (!key) throw new Error('QUO_API_KEY not configured');
  return { Authorization: key, 'Content-Type': 'application/json' };
}

async function listInboxes() {
  const res = await axios.get(`${BASE_URL}/phone-numbers`, {
    headers: quoHeaders(),
    timeout: 8000,
  });
  return res.data?.data || res.data || [];
}

async function createOrUpdateContact(lead) {
  const headers = quoHeaders();
  const body = {
    firstName:   lead.owner_first_name || (lead.owner_name || '').split(' ')[0] || 'Owner',
    lastName:    lead.owner_last_name  || (lead.owner_name || '').split(' ').slice(1).join(' ') || '',
    phoneNumber: lead.primary_phone,
    company:     'Property Owner',
    customFields: {
      propertyAddress: lead.address_normalized || lead.address_raw,
      leadType:        lead.lead_type,
      county:          lead.county,
      leadScore:       String(lead.lead_score),
      filingDate:      lead.filing_date || '',
      estimatedValue:  lead.estimated_value ? `$${Number(lead.estimated_value).toLocaleString()}` : '',
      equityPct:       lead.equity_pct != null ? `${lead.equity_pct}%` : '',
      absenteeOwner:   lead.absentee_owner ? 'Yes' : 'No',
    },
  };

  try {
    // Check if contact already exists by phone
    if (lead.quo_contact_id) {
      await axios.patch(`${BASE_URL}/contacts/${lead.quo_contact_id}`, body, { headers, timeout: 8000 });
      return lead.quo_contact_id;
    }

    const res = await axios.post(`${BASE_URL}/contacts`, body, { headers, timeout: 8000 });
    const contactId = res.data?.data?.id || res.data?.id;
    if (contactId) updateLead(lead.id, { quo_contact_id: contactId });
    return contactId;
  } catch (err) {
    console.error(`[quo] Contact upsert failed for lead ${lead.id}: ${err.message}`);
    return null;
  }
}

function buildSmsText(lead) {
  const template = process.env.SMS_TEMPLATE
    || 'Hi {firstName}! This is {agentName} with {company}. I noticed your property at {address} and wanted to discuss a potential cash offer — no repairs or showings needed. Reply STOP to opt out.';

  const firstName = lead.owner_first_name
    || (lead.owner_name || '').split(' ')[0]
    || 'there';

  return template
    .replace('{firstName}',  firstName)
    .replace('{agentName}',  process.env.OUTREACH_AGENT_NAME || 'Your Agent')
    .replace('{company}',    process.env.OUTREACH_COMPANY    || 'Our Company')
    .replace('{address}',    lead.address_normalized || lead.address_raw || 'your property');
}

async function sendSms(lead, message) {
  const fromNumber = process.env.QUO_FROM_NUMBER;
  if (!fromNumber) throw new Error('QUO_FROM_NUMBER not configured');

  const res = await axios.post(
    `${BASE_URL}/messages`,
    {
      content: message,
      from:    fromNumber,
      to:      [lead.primary_phone],
    },
    { headers: quoHeaders(), timeout: 10000 }
  );
  return res.data?.data?.id || res.data?.id || null;
}

async function queueOutreach(lead) {
  const autoSend = process.env.OUTREACH_AUTO_SEND === 'true';
  const message  = buildSmsText(lead);

  // Always create/update the contact in Quo for visibility
  let contactId = null;
  if (process.env.QUO_API_KEY) {
    contactId = await createOrUpdateContact(lead);
  }

  if (!autoSend) {
    // MVP: save draft locally, no automatic send
    const logId = logOutreach(lead.id, {
      channel:      'sms',
      direction:    'outbound',
      status:       'draft',
      message_text: message,
      notes:        'Draft – pending manual send from Quo',
    });
    updateLead(lead.id, { pipeline_status: 'approved' });
    console.log(`[quo] Draft queued for lead ${lead.id} (contact: ${contactId})`);
    return { draft: true, logId, contactId, message };
  }

  // Auto-send mode
  try {
    const msgId = await sendSms(lead, message);
    logOutreach(lead.id, {
      channel:        'sms',
      direction:      'outbound',
      status:         'sent',
      message_text:   message,
      quo_message_id: msgId,
    });
    updateLead(lead.id, { pipeline_status: 'contacted', last_outreach_at: new Date().toISOString() });
    console.log(`[quo] SMS sent for lead ${lead.id} (msgId: ${msgId})`);
    return { sent: true, msgId, contactId, message };
  } catch (err) {
    logOutreach(lead.id, {
      channel:      'sms',
      direction:    'outbound',
      status:       'failed',
      message_text: message,
      notes:        err.message,
    });
    throw err;
  }
}

// Handle inbound opt-out replies (STOP keyword)
function handleInboundMessage(lead, messageBody) {
  const body = (messageBody || '').trim().toUpperCase();
  if (['STOP', 'UNSUBSCRIBE', 'CANCEL', 'QUIT', 'END'].includes(body)) {
    const { addOptOut } = require('../db/leads');
    addOptOut(lead.primary_phone, 'sms_reply');
    updateLead(lead.id, { pipeline_status: 'dead' });
    logOutreach(lead.id, { channel: 'sms', direction: 'inbound', status: 'opted_out', message_text: messageBody });
    return { optedOut: true };
  }
  logOutreach(lead.id, { channel: 'sms', direction: 'inbound', status: 'responded', message_text: messageBody });
  updateLead(lead.id, { pipeline_status: 'responded' });
  return { responded: true };
}

module.exports = { queueOutreach, handleInboundMessage, buildSmsText, listInboxes };

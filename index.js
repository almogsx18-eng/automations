require('dotenv').config();
const express = require('express');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const app = express();
app.use(express.json());

const GROUP_ID = process.env.WHATSAPP_GROUP_ID;
const PORT = process.env.PORT || 3000;

const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: {
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  },
});

client.on('qr', (qr) => {
  console.log('סרוק את הקוד הבא עם ווצאפ:');
  qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
  console.log('WhatsApp מחובר ומוכן');
});

client.on('auth_failure', () => {
  console.error('שגיאת אימות WhatsApp - הפעל מחדש וסרוק את הקוד');
});

client.initialize();

// Helper: list all groups the WhatsApp account is part of
app.get('/groups', async (req, res) => {
  try {
    const chats = await client.getChats();
    const groups = chats
      .filter((c) => c.isGroup)
      .map((c) => ({ id: c.id._serialized, name: c.name }));
    res.json(groups);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Webhook called by Quo / Make with lead details
// Expected body (generic – adjust field names to match actual Quo/Make payload):
// {
//   "name": "ישראל ישראלי",
//   "phone": "0501234567",       <- מספר הטלפון של השולח
//   "email": "israel@example.com",
//   "property_address": "רחוב הרצל 1, תל אביב"   <- אופציונלי
// }
app.post('/webhook', async (req, res) => {
  try {
    const { name, phone, email, property_address } = req.body;

    if (!name || !phone || !email) {
      return res.status(400).json({ error: 'חסרים שדות חובה: name, phone, email' });
    }

    if (!GROUP_ID) {
      return res.status(500).json({ error: 'WHATSAPP_GROUP_ID לא מוגדר ב-.env' });
    }

    const lines = [`name: ${name}`, `phone: ${phone}`, `email: ${email}`];
    if (property_address) lines.push(`address: ${property_address}`);
    const message = lines.join('\n');

    await client.sendMessage(GROUP_ID, message);

    console.log(`הודעה נשלחה עבור ${name}`);
    res.json({ success: true });
  } catch (err) {
    console.error('שגיאה בשליחת הודעה:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`שרת פועל על פורט ${PORT}`);
});

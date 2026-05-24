require('dotenv').config();
const Database = require('better-sqlite3');
const path = require('path');
const { initializeSchema } = require('./schema');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '../../data/leads.db');

let db;

function getDb() {
  if (!db) {
    const dir = path.dirname(path.resolve(DB_PATH));
    require('fs').mkdirSync(dir, { recursive: true });
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initializeSchema(db);
  }
  return db;
}

module.exports = { getDb };

import crypto from 'node:crypto';
import fs from 'node:fs';

const tokenFile = new URL('../config/agent-token', import.meta.url);
const configFile = new URL('../config/booking.json', import.meta.url);
const example = new URL('../config/booking.example.json', import.meta.url);
if (!fs.existsSync(tokenFile)) fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
const token = fs.readFileSync(tokenFile, 'utf8').trim();
if (token.length < 24) throw new Error('Existing agent token is too short; replace it before deploying.');
const config = JSON.parse(fs.readFileSync(fs.existsSync(configFile) ? configFile : example, 'utf8'));
config.agentTokenHash = crypto.createHash('sha256').update(token).digest('hex');
delete config.agentToken;
config.agentTokenFile = '';
fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');
console.log('Deployment settings prepared. Private token stays in config/agent-token; the image receives only its SHA-256 hash.');

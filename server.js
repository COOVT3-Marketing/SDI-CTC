require('dotenv').config();
const express = require('express');
const { spawn } = require('child_process');
const path = require('path');

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const WEBHOOK_SECRET = (process.env.WEBHOOK_SECRET || '').trim();
const MAX_CONCURRENT = Math.max(1, Number(process.env.MAX_CONCURRENT || 10));

const queue = [];
let activeCount = 0;

function launchBot(job) {
  activeCount++;
  const botFile = path.join(__dirname, 'bot.js');

  const childEnv = {
    ...process.env,
    DISPLAY: process.env.DISPLAY || ':99',
    USER_PHONE: String(job.user_phone || ''),
    USER_STATE: String(job.user_state || 'California'),
    USER_ZIP: String(job.user_zip || ''),
    FORM_TIMESTAMP: String(job.form_timestamp || ''),
    ROW_NUMBER: String(job.row_number || '')
  };

  console.log(
    `[START] Row=${job.row_number || '-'} | Phone=${job.user_phone} | Active=${activeCount}/${MAX_CONCURRENT} | Queued=${queue.length}`
  );

  const args = process.platform === 'linux'
    ? ['xvfb-run', '--auto-servernum', '--server-args=-screen 0 1280x960x24', 'node', botFile]
    : ['node', botFile];

  const cmd = args[0];
  const cmdArgs = args.slice(1);

  const child = spawn(cmd, cmdArgs, { env: childEnv, stdio: 'inherit' });

  child.on('close', (code) => {
    activeCount--;
    console.log(`[DONE] Row=${job.row_number || '-'} | Code=${code} | Active=${activeCount}/${MAX_CONCURRENT}`);
    drainQueue();
  });

  child.on('error', (err) => {
    activeCount--;
    console.error(`[SPAWN_ERR] Row=${job.row_number || '-'}:`, err.message);
    drainQueue();
  });
}

function drainQueue() {
  while (activeCount < MAX_CONCURRENT && queue.length > 0) {
    const nextJob = queue.shift();
    launchBot(nextJob);
  }
}

app.get('/', (req, res) => {
  res.json({ service: 'ctc-render-runner', ok: true });
});

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    active: activeCount,
    queued: queue.length,
    maxConcurrent: MAX_CONCURRENT,
    uptimeSec: Math.floor(process.uptime())
  });
});

app.post('/run-bot', (req, res) => {
  const token = req.headers['x-webhook-secret'] || req.body?.secret || '';
  if (!WEBHOOK_SECRET || token !== WEBHOOK_SECRET) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  const { user_phone, user_state, user_zip, form_timestamp, row_number } = req.body || {};
  if (!user_phone || !String(user_phone).trim()) {
    return res.status(400).json({ ok: false, error: 'Missing user_phone' });
  }

  queue.push({
    user_phone: String(user_phone).trim(),
    user_state: String(user_state || 'California').trim(),
    user_zip: String(user_zip || '').trim(),
    form_timestamp: String(form_timestamp || '').trim(),
    row_number: String(row_number || '').trim()
  });

  drainQueue();

  return res.status(202).json({
    ok: true,
    status: 'accepted',
    active: activeCount,
    queued: queue.length
  });
});

app.listen(PORT, () => {
  console.log(`Runner active on port ${PORT} (MAX_CONCURRENT=${MAX_CONCURRENT})`);
});

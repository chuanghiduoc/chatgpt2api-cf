#!/usr/bin/env node
// language: JavaScript, file: scripts/adb-signup.mjs, target: Node 24 + rooted Android/LDPlayer
// Auto-create a no-email ChatGPT Android account via ADB and print account info + current free-plan limits.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const PKG = 'com.openai.chatgpt';
const PREFS = '/data/data/com.openai.chatgpt/shared_prefs/com.auth0.authentication.storage.xml';
const DEVICE_UUID_FILE = '/data/data/com.openai.chatgpt/files/datastore/global_device_uuid.json';
const BASE = 'https://android.chat.openai.com';

function parseArgs(argv) {
  const nameWords = ['Alpha', 'Bravo', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Victor', 'Whiskey', 'Xray', 'Yankee', 'Zulu'];
  const opts = {
    adb: process.env.ADB || (fs.existsSync('D:/LDPlayer/LDPlayer9/adb.exe') ? 'D:/LDPlayer/LDPlayer9/adb.exe' : 'adb'),
    serial: process.env.ADB_SERIAL || 'emulator-5554',
    name: `Auto User ${nameWords[Math.floor(Math.random() * nameWords.length)]}`,
    age: 24 + Math.floor(Math.random() * 10),
    keepData: false,
    json: false,
    out: '',
    timeoutMs: Number(process.env.SIGNUP_TIMEOUT_MS || 90000),
    loginTimeoutMs: Number(process.env.SIGNUP_LOGIN_TIMEOUT_MS || 45000),
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adb') opts.adb = argv[++i];
    else if (a === '--serial') opts.serial = argv[++i];
    else if (a === '--name') opts.name = argv[++i];
    else if (a === '--age') opts.age = Number(argv[++i]);
    else if (a === '--keep-data') opts.keepData = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/adb-signup.mjs [--adb PATH] [--serial ID] [--name "First Last"] [--age N] [--json] [--out FILE]');
      process.exit(0);
    } else throw new Error(`Unknown arg: ${a}`);
  }
  if (typeof opts.name !== 'string' || !/^[A-Za-z]+(?: [A-Za-z]+)+$/.test(opts.name.trim())) {
    throw new Error('Invalid --name: use ASCII letters and spaces only (at least two words, no digits)');
  }
  opts.name = opts.name.trim();
  if (!Number.isInteger(opts.age) || opts.age < 18 || opts.age > 100) throw new Error('Invalid --age (use an integer 18..100)');
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const debugLog = process.env.SIGNUP_DEBUG ? (...args) => console.error('[signup]', ...args) : () => {};

function makeAdb(opts) {
  const run = (...args) => execFileSync(opts.adb, ['-s', opts.serial, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000,
  }).trim();
  const tryRun = (...args) => {
    try { return run(...args); } catch { return ''; }
  };
  return { run, tryRun };
}

function xmlUnescape(s) {
  return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function parseUi(xml) {
  const nodes = [];
  for (const m of xml.matchAll(/<node\b[^>]*>/g)) {
    const tag = m[0];
    const attr = (name) => {
      const mm = tag.match(new RegExp(`${name}="([^"]*)"`));
      return mm ? xmlUnescape(mm[1]) : '';
    };
    const text = attr('text');
    const desc = attr('content-desc');
    const cls = attr('class');
    const bounds = attr('bounds');
    const bm = bounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (!bm) continue;
    const [x1, y1, x2, y2] = bm.slice(1).map(Number);
    nodes.push({ text, desc, cls, bounds: { x1, y1, x2, y2 }, cx: Math.round((x1 + x2) / 2), cy: Math.round((y1 + y2) / 2) });
  }
  return nodes;
}

function getUi(adb) {
  try {
    adb.tryRun('shell', 'rm', '-f', '/sdcard/ui_auto.xml');
    const out = adb.tryRun('shell', 'uiautomator', 'dump', '/sdcard/ui_auto.xml');
    if (!/dumped to/i.test(out)) return null;
    const xml = adb.tryRun('shell', 'cat', '/sdcard/ui_auto.xml');
    if (!xml.includes('<hierarchy')) return null;
    return { xml, nodes: parseUi(xml) };
  } catch { return null; }
}

async function waitForUi(adb, predicate, timeoutMs, label) {
  const t0 = Date.now();
  let lastTexts = [];
  while (Date.now() - t0 < timeoutMs) {
    const ui = getUi(adb);
    if (ui) {
      lastTexts = ui.nodes.map((n) => n.text || n.desc).filter(Boolean).slice(0, 8);
      // Dismiss a stray Google account chooser / Play Services dialog if one is covering the app.
      if (ui.nodes.some((n) => /Dùng tài khoản của bạn cho ChatGPT|Choose an account/i.test(`${n.text} ${n.desc}`))) {
        const close = findNode(ui.nodes, /^(Đóng|Close|Hủy|Cancel)$/i) || ui.nodes.find((n) => /^(Close|Đóng)$/i.test((n.desc || '').trim()));
        if (close) {
          debugLog('dismiss stray dialog:', close.text || close.desc);
          tapNode(adb, close);
          await sleep(900);
          continue;
        }
      }
      if (predicate(ui.nodes, ui)) {
        debugLog(`found ${label} after ${Date.now() - t0}ms`);
        return ui;
      }
    }
    await sleep(800);
  }
  throw new Error(`Timed out waiting for ${label} (${Math.round(timeoutMs / 1000)}s); screen=${JSON.stringify(lastTexts)}`);
}

function findNode(nodes, regex) {
  return nodes.find((n) => regex.test(n.text || '') || regex.test(n.desc || ''));
}

function tapNode(adb, node) {
  adb.run('shell', 'input', 'tap', String(node.cx), String(node.cy));
}

function rawScreencap(opts) {
  return execFileSync(opts.adb, ['-s', opts.serial, 'exec-out', 'screencap'], {
    maxBuffer: 64 * 1024 * 1024, timeout: 15000,
  });
}

function isDarkAt(buf, x, y) {
  const w = buf.readUInt32LE(0);
  const h = buf.readUInt32LE(4);
  if (!w || !h) return false;
  const px = Math.round((x * w) / 1600);
  const py = Math.round((y * h) / 900);
  const o = 12 + (py * w + px) * 4;
  if (o + 3 >= buf.length) return false;
  return buf[o] + buf[o + 1] + buf[o + 2] < 360;
}

async function waitForDark(opts, x, y, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (isDarkAt(rawScreencap(opts), x, y)) {
        debugLog(`found ${label} after ${Date.now() - t0}ms`);
        return true;
      }
    } catch {}
    await sleep(700);
  }
  throw new Error(`Timed out waiting for ${label} (${Math.round(timeoutMs / 1000)}s)`);
}

function tapDesign(adb, opts, x, y) {
  const m = adb.run('shell', 'wm', 'size').match(/(\d+)x(\d+)/);
  const w = m ? Number(m[1]) : 1600;
  const h = m ? Number(m[2]) : 900;
  adb.run('shell', 'input', 'tap', String(Math.round((x * w) / 1600)), String(Math.round((y * h) / 900)));
}

function inputText(adb, text) {
  const escaped = String(text).replace(/ /g, '%s').replace(/([()<>|;&*\\"'`$!?~])/g, '\\$1');
  adb.run('shell', 'input', 'text', escaped);
}

function decodeJwt(tok) {
  try { return JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
}

function extractSession(prefsXml) {
  const values = new Map();
  for (const m of prefsXml.matchAll(/<string name="([^"]+)">([\s\S]*?)<\/string>/g)) {
    values.set(m[1], xmlUnescape(m[2]));
  }
  let workspaceTokens = null;
  let plainAccess = null;
  let refreshToken = null;
  let idToken = null;
  for (const [k, v] of values) {
    if (k.endsWith('.workspace_tokens')) {
      try { workspaceTokens = JSON.parse(v); } catch {}
    }
    if (k.endsWith('.com.auth0.access_token')) plainAccess = v;
    if (k.endsWith('.com.auth0.refresh_token')) refreshToken = v;
    if (k.endsWith('.com.auth0.id_token')) idToken = v;
  }
  const candidates = [];
  if (workspaceTokens && workspaceTokens.tokens && typeof workspaceTokens.tokens === 'object') {
    for (const entry of Object.values(workspaceTokens.tokens)) {
      if (entry && typeof entry.value === 'string') candidates.push(entry.value);
    }
  }
  if (plainAccess) candidates.push(plainAccess);
  let token = null;
  for (const c of candidates) {
    const p = decodeJwt(c);
    const auth = p?.['https://api.openai.com/auth'];
    if (auth && auth.chatgpt_account_id) { token = c; break; }
  }
  if (!token && candidates.length) token = candidates[candidates.length - 1];
  const payload = token ? decodeJwt(token) : null;
  const auth = payload?.['https://api.openai.com/auth'] || {};
  return {
    token,
    refreshToken,
    idToken,
    userId: auth.chatgpt_user_id || auth.user_id || null,
    accountId: auth.chatgpt_account_id || null,
    planType: auth.chatgpt_plan_type || null,
    authProvider: payload?.auth_provider || null,
    expiresAt: payload?.exp ? new Date(payload.exp * 1000).toISOString() : null,
  };
}

async function inspectAccount(token, deviceId) {
  const headers = {
    Authorization: `DPoP ${token}`,
    'OAI-Device-Id': deviceId,
    'OAI-Client-Type': 'android',
    'OAI-Package-Name': PKG,
    'User-Agent': 'ChatGPT/1.2026.349 (Android 9; 22081212C; build 2634921)',
    'Accept-Language': 'vi-VN,vi;q=0.9',
    'X-Device-Tier': 'mid',
    'ChatGPT-Residency-Region': 'no_constraint',
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const get = async (path) => {
    const res = await fetch(BASE + path, { headers: { ...headers, 'X-OpenAI-Target-Path': path.split('?')[0] } });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  };
  const post = async (path, body) => {
    const res = await fetch(BASE + path, {
      method: 'POST',
      headers: { ...headers, 'X-OpenAI-Target-Path': path.split('?')[0] },
      body: JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  };
  const [me, init, models, check] = await Promise.all([
    get('/backend-api/me'),
    post('/backend-api/conversation/init', {}),
    get('/backend-api/models?iim=false&supports_model_picker_upgrade_presets=true'),
    get('/backend-api/accounts/check/v4-2023-04-27'),
  ]);
  const limits = init.json && init.json.limits_progress
    ? Object.fromEntries(init.json.limits_progress.map((x) => [x.feature_name, { remaining: x.remaining, reset_after: x.reset_after }]))
    : null;
  const account = check.json?.accounts && Object.values(check.json.accounts)[0];
  return {
    me: me.json,
    planType: account?.account?.plan_type || null,
    accountId: account?.account?.account_id || null,
    features: account?.features || [],
    limits,
    blockedFeatures: init.json?.blocked_features || [],
    modelLimits: init.json?.model_limits || [],
    defaultModel: init.json?.default_model_slug || null,
    fileAttachmentLimits: init.json?.file_attachment_limits || null,
    models: Array.isArray(models.json?.models) ? models.json.models.map((m) => ({ slug: m.slug, max_tokens: m.max_tokens, reasoning_type: m.reasoning_type })) : [],
    rawStatus: { me: me.status, init: init.status, models: models.status, check: check.status },
  };
}

const isOnboarding = (nodes) => nodes.some((n) => /Hãy cho chúng tôi biết về bạn|Tell us about you|Xác nhận độ tuổi|Confirm your age/i.test(n.text));

async function fillOnboarding(adb, opts) {
  // Onboarding has a blinking text cursor, so uiautomator dump cannot go idle.
  // Detect the dark primary button via raw screencap pixel and fill by layout coords.
  await waitForDark(opts, 400, 649, 60000, 'onboarding screen');
  tapDesign(adb, opts, 700, 430);
  await sleep(350);
  inputText(adb, opts.name);
  await sleep(350);
  tapDesign(adb, opts, 500, 553);
  await sleep(350);
  inputText(adb, String(opts.age));
  await sleep(450);
  // Tap "Start chatting" / "Continue"; some builds show a final age-confirm step next.
  for (let attempt = 0; attempt < 3; attempt++) {
    debugLog('tap onboarding primary button, attempt', attempt + 1);
    tapDesign(adb, opts, 800, 649);
    for (let i = 0; i < 12; i++) {
      await sleep(1000);
      const prefs = adb.tryRun('shell', 'cat', PREFS);
      if (prefs.includes('workspace_tokens') && prefs.includes('access_token')) return;
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  const adb = makeAdb(opts);
  const devices = adb.run('devices');
  if (!devices.includes(opts.serial)) throw new Error(`Device ${opts.serial} not found in:\n${devices}`);
  const root = adb.run('shell', 'id');
  if (!/uid=0/.test(root)) adb.tryRun('root');

  let actionBtn = null;
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (!opts.keepData || attempt > 1) {
      adb.tryRun('shell', 'am', 'force-stop', PKG);
      const cleared = adb.run('shell', 'pm', 'clear', PKG);
      if (!/Success/i.test(cleared)) throw new Error(`pm clear failed: ${cleared}`);
    }
    adb.tryRun('shell', 'input', 'keyevent', '3');
    await sleep(500);
    adb.run('shell', 'monkey', '-p', PKG, '-c', 'android.intent.category.LAUNCHER', '1');

    // Wait for the welcome screen buttons. No-email signup is A/B-gated on some
    // installs; when the variant only offers Google/login, clear and retry for a
    // fresh device UUID bucket.
    const ui = await waitForUi(
      adb,
      (nodes) =>
        nodes.some((n) =>
          /Đăng ký không cần email|Sign up without email|Tiếp tục với tư cách khách|Continue as guest|Tiếp tục với Google|Continue with Google|Đăng nhập hoặc đăng ký|Log in or sign up|Bỏ qua|Skip/i.test(n.text)
        ),
      Math.min(opts.timeoutMs, 55000),
      'welcome screen'
    );
    actionBtn =
      findNode(ui.nodes, /Đăng ký không cần email|Sign up without email/i) ||
      findNode(ui.nodes, /Tiếp tục với tư cách khách|Continue as guest/i);
    if (actionBtn) break;
    debugLog(`attempt ${attempt}: welcome variant has no no-email signup/guest button; retrying`);
    if (attempt === maxAttempts) {
      throw new Error('No no-email signup/guest option after retries (account creation A/B variant not offered)');
    }
  }
  debugLog('tap welcome action:', actionBtn.text, actionBtn.cx, actionBtn.cy);
  tapNode(adb, actionBtn);
  // Do not uiautomator-dump here: the onboarding EditText cursor keeps Compose
  // from reaching idle state; wait for the dark primary button via raw pixels.
  await fillOnboarding(adb, opts);

  // Wait for the auth session to appear in shared_prefs.
  const tw = Date.now();
  let prefs = '';
  let session = null;
  while (Date.now() - tw < opts.loginTimeoutMs) {
    prefs = adb.tryRun('shell', 'cat', PREFS);
    if (prefs.includes('workspace_tokens') && prefs.includes('access_token')) {
      session = extractSession(prefs);
      if (session.token) break;
    }
    await sleep(1000);
  }
  if (!session || !session.token) {
    const errUi = getUi(adb);
    const texts = errUi ? errUi.nodes.map((n) => n.text).filter(Boolean).slice(0, 12) : [];
    throw new Error(`Timed out waiting for ChatGPT auth session (login/signup failed?). Screen: ${JSON.stringify(texts)}`);
  }

  const uuidRaw = adb.tryRun('shell', 'cat', DEVICE_UUID_FILE);
  let deviceId = '';
  try { deviceId = JSON.parse(uuidRaw).d || ''; } catch {}
  if (!deviceId) deviceId = adb.tryRun('shell', 'settings', 'get', 'secure', 'android_id');

  const inspection = await inspectAccount(session.token, deviceId);
  const finalAccountId = session.accountId || inspection.accountId || null;
  const finalPlanType = inspection.planType || session.planType || null;
  const finalUserId = session.userId || inspection.me?.id || null;
  const result = {
    ok: true,
    created: { name: opts.name, age: opts.age, deviceId, userId: finalUserId, accountId: finalAccountId, planType: finalPlanType, authProvider: session.authProvider, tokenExpiresAt: session.expiresAt },
    token: session.token,
    refreshToken: session.refreshToken,
    idToken: session.idToken,
    account: inspection.me,
    planType: finalPlanType,
    limits: inspection.limits,
    blockedFeatures: inspection.blockedFeatures,
    fileAttachmentLimits: inspection.fileAttachmentLimits,
    defaultModel: inspection.defaultModel,
    models: inspection.models,
    features: inspection.features,
    rawStatus: inspection.rawStatus,
  };
  if (opts.out) fs.writeFileSync(opts.out, JSON.stringify(result, null, 2));
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`created account: ${opts.name} (age ${opts.age})`);
    console.log(`user=${finalUserId} account=${finalAccountId} plan=${finalPlanType} provider=${session.authProvider}`);
    console.log(`email=${inspection.me?.email ?? 'null'} country=${inspection.me?.country ?? '?'} device=${deviceId}`);
    console.log('limits:', JSON.stringify(result.limits));
    console.log('models:', result.models.map((m) => `${m.slug}(${m.max_tokens})`).slice(0, 8).join(', '));
    if (opts.out) console.log(`saved: ${opts.out}`);
  }
}

main().catch((err) => {
  console.error('SIGNUP_FAILED:', err.message);
  process.exit(1);
});

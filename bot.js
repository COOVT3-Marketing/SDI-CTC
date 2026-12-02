const { chromium } = require('playwright');

const USER_STATE = (process.env.USER_STATE || 'California').trim();
const USER_PHONE = (process.env.USER_PHONE || '').trim();
const USER_ZIP = (process.env.USER_ZIP || '').trim();
const FORM_TIMESTAMP = (process.env.FORM_TIMESTAMP || '').trim();
const ROW_NUMBER = (process.env.ROW_NUMBER || '').trim();

const TARGET_URL = (process.env.LANDING_PAGE_URL || 'https://securedrive-insurance.com/quotes').replace(/\/$/, '');
const GOOGLE_WEBHOOK_URL = process.env.GOOGLE_WEBHOOK_URL || '';

const DEFAULT_SERVER = 'http://gate.decodo.com:10002';
const DEFAULT_USERNAME = process.env.PROXY_USERNAME || '';
const DEFAULT_PASSWORD = process.env.PROXY_PASSWORD || '';

const getRandomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  if (!USER_PHONE) {
    console.error('[ABORTED] USER_PHONE is empty.');
    process.exit(1);
  }

  console.log(`[BOT INIT] Row=${ROW_NUMBER || 'N/A'} | Phone=${USER_PHONE} | State=${USER_STATE} | Zip=${USER_ZIP}`);

  const envServer = (process.env.PROXY_SERVER || '').trim().replace(/^["']|["']$/g, '');
  const envUser = (process.env.PROXY_USERNAME || '').trim().replace(/^["']|["']$/g, '');
  const envPass = (process.env.PROXY_PASSWORD || '').trim().replace(/^["']|["']$/g, '');

  const baseServer = envServer.length > 5 ? envServer : DEFAULT_SERVER;
  const baseUsername = envUser || DEFAULT_USERNAME;
  const basePassword = envPass || DEFAULT_PASSWORD;

  let finalUsername = baseUsername;
  if (USER_STATE && baseUsername) {
    const formattedState = USER_STATE.toLowerCase().trim().replace(/\s+/g, '_');
    const randomSession = getRandomInt(100000, 999999);
    finalUsername = `user-${baseUsername}-country-us-state-us_${formattedState}-session-${randomSession}`;
  }

  let serverUrl = baseServer;
  if (!/^https?:\/\//i.test(serverUrl) && !/^socks5:\/\//i.test(serverUrl)) {
    serverUrl = `http://${serverUrl}`;
  }

  let proxyConfig;
  try {
    const parsed = new URL(serverUrl);
    proxyConfig = {
      server: `${parsed.protocol}//${parsed.host}`,
      username: finalUsername,
      password: basePassword
    };
  } catch {
    proxyConfig = {
      server: DEFAULT_SERVER,
      username: finalUsername,
      password: basePassword
    };
  }

  const browser = await chromium.launch({
    headless: false,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-zygote'
    ],
    proxy: proxyConfig
  });

  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: 'en-US',
    timezoneId: 'America/New_York'
  });

  const page = await context.newPage();
  const startTime = Date.now();

  try {
    console.log(`1. Opening ${TARGET_URL}`);
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await delay(2500);

    console.log('2. Scrolling & reading session...');
    const scrollSteps = [350, 750, 1200, 1600, 2100];
    for (const pos of scrollSteps) {
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'smooth' }), pos);
      await page.mouse.move(getRandomInt(50, 300), getRandomInt(100, 500)).catch(() => {});
      await delay(getRandomInt(3500, 5000));
    }

    console.log('3. Scrolling back to top...');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
    await delay(2000);

    await page
      .waitForFunction(() => {
        const tf =
          document.getElementById('xxTrustedFormCertUrl')?.value ||
          document.querySelector('input[name="xxTrustedFormCertUrl"]')?.value;
        const jn =
          document.getElementById('leadid_token')?.value ||
          document.querySelector('input[name="jornaya_leadid"]')?.value;
        return Boolean(tf || jn);
      }, { timeout: 15000 })
      .catch(() => console.log('[WARN] Token wait timed out, continuing...'));

    const targetSessionTime = getRandomInt(36000, 40000);
    const remainingDelay = targetSessionTime - (Date.now() - startTime);
    if (remainingDelay > 0) {
      await delay(remainingDelay);
    }

    console.log('4. Clicking Click-to-Call target...');
    const callBtn = page
      .locator('a[href^="tel:"], button:has-text("Call"), a:has-text("Call"), .click-to-call')
      .first();
    if ((await callBtn.count()) > 0) {
      await callBtn.click({ force: true }).catch(() => {});
    } else {
      await page.mouse.click(196, 400).catch(() => {});
    }
    await delay(1500);

    console.log('5. Extracting IP & tokens...');
    const extractedData = await page.evaluate(async () => {
      let publicIp = '';
      try {
        const ipRes = await fetch('https://api.ipify.org?format=json');
        const ipData = await ipRes.json();
        publicIp = ipData.ip || '';
      } catch {}

      const certUrl =
        document.getElementById('xxTrustedFormCertUrl')?.value ||
        document.querySelector('input[name="xxTrustedFormCertUrl"]')?.value ||
        '';

      const pingUrl =
        document.getElementById('xxTrustedFormPingUrl_0')?.value ||
        document.querySelector('input[name="xxTrustedFormPingUrl"]')?.value ||
        '';

      let rawToken = document.getElementById('xxTrustedFormToken_0')?.value || '';
      if (!rawToken && certUrl) {
        const match = certUrl.match(/([a-f0-9]{40})/i);
        rawToken = match ? match[1] : '';
      } else if (rawToken.includes('/')) {
        const parts = rawToken.split('/');
        rawToken = parts[parts.length - 1];
      }

      const jornayaId =
        document.getElementById('leadid_token')?.value ||
        document.querySelector('input[name="jornaya_leadid"]')?.value ||
        '';

      return {
        publicIp,
        certUrl,
        pingUrl,
        rawToken,
        jornayaId,
        pageUrl: window.location.href
      };
    });

    const payload = {
      submissionType: 'CLICK_TO_CALL',
      rowNumber: ROW_NUMBER,
      formTimestamp: FORM_TIMESTAMP,
      phone: USER_PHONE,
      state: USER_STATE,
      zipCode: USER_ZIP,
      ipAddress: extractedData.publicIp,
      pageUrl: extractedData.pageUrl,
      xxTrustedFormUrl: extractedData.certUrl,
      xxTrustedFormToken: extractedData.rawToken,
      xxTrustedFormPingUrl: extractedData.pingUrl,
      jornayaLeadId: extractedData.jornayaId,
      timestamp: new Date().toISOString()
    };

    if (GOOGLE_WEBHOOK_URL) {
      const res = await fetch(GOOGLE_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'follow'
      });
      const text = await res.text();
      console.log(`[WEBHOOK ${res.status}]`, text);
    } else {
      console.log('[PAYLOAD]', JSON.stringify(payload));
    }

    await delay(1500);
  } catch (err) {
    console.error('[BOT ERROR]', err.message);
  } finally {
    await browser.close();
  }
})();

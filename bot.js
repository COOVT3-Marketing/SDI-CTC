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

const US_STATE_MAP = {
  al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california',
  co: 'colorado', ct: 'connecticut', de: 'delaware', fl: 'florida', ga: 'georgia',
  hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa',
  ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland',
  ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri',
  mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new_hampshire', nj: 'new_jersey',
  nm: 'new_mexico', ny: 'new_york', nc: 'north_carolina', nd: 'north_dakota', oh: 'ohio',
  ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode_island', sc: 'south_carolina',
  sd: 'south_dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont',
  va: 'virginia', wa: 'washington', wv: 'west_virginia', wi: 'wisconsin', wy: 'wyoming',
  dc: 'district_of_columbia'
};

const getRandomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function formatStateForProxy(rawState) {
  if (!rawState) return '';
  const cleaned = rawState.toLowerCase().trim().replace(/^us_/, '').replace(/\s+/g, '_');
  return US_STATE_MAP[cleaned] || cleaned;
}

function buildProxyConfig(baseServer, baseUsername, basePassword, rawState) {
  let finalUsername = baseUsername;
  const formattedState = formatStateForProxy(rawState);
  if (formattedState && baseUsername) {
    const randomSession = getRandomInt(100000, 999999);
    finalUsername = `user-${baseUsername}-country-us-state-us_${formattedState}-session-${randomSession}`;
  }

  let serverUrl = baseServer;
  if (!/^https?:\/\//i.test(serverUrl) && !/^socks5:\/\//i.test(serverUrl)) {
    serverUrl = `http://${serverUrl}`;
  }

  try {
    const parsed = new URL(serverUrl);
    return {
      server: `${parsed.protocol}//${parsed.host}`,
      username: finalUsername,
      password: basePassword
    };
  } catch {
    return {
      server: DEFAULT_SERVER,
      username: finalUsername,
      password: basePassword
    };
  }
}

async function createBrowserSession(baseServer, baseUsername, basePassword, rawState) {
  const proxyConfig = buildProxyConfig(baseServer, baseUsername, basePassword, rawState);
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-zygote'
    ],
    proxy: baseUsername ? proxyConfig : undefined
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
  page.setDefaultTimeout(25000);

  page.on('response', (res) => {
    if (res.status() >= 400) {
      console.log(`[HTTP ${res.status()}] ${res.url()}`);
    }
  });

  page.on('requestfailed', (req) => {
    const errText = req.failure()?.errorText || 'unknown';
    if (!errText.includes('ERR_ABORTED')) {
      console.log(`[REQ FAILED] ${req.url()} -> ${errText}`);
    }
  });

  return { browser, page };
}

async function navigateResilient(page, url) {
  let response = null;
  try {
    response = await page.goto(url, { waitUntil: 'commit', timeout: 30000 });
  } catch (err) {
    const currentUrl = page.url();
    if (!currentUrl || currentUrl === 'about:blank' || currentUrl.startsWith('chrome-error://')) {
      throw err;
    }
    console.log(`[WARN] goto commit slow (${err.message.split('\n')[0]}), checking loaded page...`);
  }

  await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {
    console.log('[WARN] domcontentloaded took >15s, continuing with available DOM...');
  });

  const finalUrl = page.url();
  if (!finalUrl || finalUrl === 'about:blank' || finalUrl.startsWith('chrome-error://')) {
    throw new Error(`Failed to open valid page. Current URL: ${finalUrl}`);
  }

  if (response && response.status() >= 400) {
    throw new Error(`Target responded with HTTP ${response.status()}`);
  }
}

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

  let browser = null;
  let page = null;
  let startTime = Date.now();

  try {
    console.log(`1. Opening ${TARGET_URL}`);
    const maxAttempts = 2;
    let lastNavError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (browser) {
        await browser.close().catch(() => {});
      }
      const session = await createBrowserSession(baseServer, baseUsername, basePassword, USER_STATE);
      browser = session.browser;
      page = session.page;
      startTime = Date.now();

      try {
        await navigateResilient(page, TARGET_URL);
        lastNavError = null;
        break;
      } catch (err) {
        lastNavError = err;
        console.log(`[WARN] Attempt ${attempt}/${maxAttempts} failed: ${err.message.split('\n')[0]}`);
        if (attempt < maxAttempts) {
          await delay(1500);
        }
      }
    }

    if (lastNavError) {
      throw lastNavError;
    }

    await delay(2500);

    console.log('2. Scrolling & reading session...');
    const scrollSteps = [350, 750, 1200, 1600, 2100];
    for (const pos of scrollSteps) {
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'smooth' }), pos).catch(() => {});
      await page.mouse.move(getRandomInt(50, 300), getRandomInt(100, 500)).catch(() => {});
      await delay(getRandomInt(3500, 5000));
    }

    console.log('3. Scrolling back to top...');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })).catch(() => {});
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
    process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
})();

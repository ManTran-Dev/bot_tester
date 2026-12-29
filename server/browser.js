// Headless browser helpers: launching Chromium, describing the page for the AI,
// and executing AI-chosen actions.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const VIEWPORT = { width: 1280, height: 800 };
const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--no-zygote',
  '--disable-extensions',
  '--mute-audio',
];

// Bundled shared libraries + fonts (see scripts/bundle-chrome-libs.sh) for minimal runtimes.
const RUNTIME_DIR = path.join(__dirname, '..', 'chrome-runtime');

function browserEnv() {
  if (!fs.existsSync(path.join(RUNTIME_DIR, 'lib'))) return undefined;
  return {
    ...process.env,
    LD_LIBRARY_PATH: [path.join(RUNTIME_DIR, 'lib'), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
    FONTCONFIG_FILE: path.join(RUNTIME_DIR, 'fonts.conf'),
  };
}

async function launchBrowser() {
  return chromium.launch({ headless: true, args: LAUNCH_ARGS, env: browserEnv() });
}

async function newContext(browser, storageState) {
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    ignoreHTTPSErrors: true,
    locale: 'vi-VN',
    ...(storageState ? { storageState } : {}),
  });
  ctx.setDefaultTimeout(15000);
  ctx.setDefaultNavigationTimeout(30000);
  return ctx;
}

/** Attach console/page error collectors to a page. */
function collectErrors(page) {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text().slice(0, 500);
      // Skip generic Chromium status line because the response listener logs the exact method + URL.
      if (/^Failed to load resource: the server responded with a status of \d+/.test(txt)) return;
      errors.push({ type: 'console', text: txt });
    }
  });
  page.on('pageerror', (err) => errors.push({ type: 'pageerror', text: String(err.message || err).slice(0, 500) }));
  page.on('response', (res) => {
    const s = res.status();
    const rt = res.request().resourceType();
    if (s >= 500 || (s >= 400 && ['document', 'xhr', 'fetch'].includes(rt))) {
      errors.push({ type: 'http', text: `${s} ${res.request().method()} ${res.url().slice(0, 260)}` });
    }
  });
  return errors;
}

/**
 * Tag visible interactive elements with data-wtb ids and return a compact description
 * plus a short visible-text excerpt, so the AI can reason about the page.
 */
async function snapshot(page, { maxElements = 120, maxText = 3000 } = {}) {
  let data;
  try {
    data = await page.evaluate(
      ({ maxElements, maxText }) => {
        document.querySelectorAll('[data-wtb]').forEach((el) => el.removeAttribute('data-wtb'));
        const sel = [
          'a[href]', 'button', 'input', 'select', 'textarea', 'summary', 'label[for]',
          '[role=button]', '[role=link]', '[role=checkbox]', '[role=radio]', '[role=tab]',
          '[role=menuitem]', '[role=option]', '[role=switch]', '[role=combobox]', '[contenteditable=true]',
          '[onclick]', '[tabindex]:not([tabindex="-1"])',
        ].join(',');
        const clean = (s, n = 80) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
        const isVisible = (el) => {
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) return false;
          const st = getComputedStyle(el);
          if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return false;
          return r.bottom > -200 && r.top < window.innerHeight * 3;
        };
        const isClickableAt = (el, r) => {
          const cx = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
          const cy = Math.min(Math.max(r.top + r.height / 2, 1), window.innerHeight - 1);
          const top = document.elementFromPoint(cx, cy);
          if (!top) return false;
          if (top === el || el.contains(top) || top.contains(el)) return true;
          if (el.labels && Array.from(el.labels).some((l) => l === top || l.contains(top))) return true;
          return false;
        };

        // Detect topmost visible modal / dialog / fixed popup covering the center of viewport.
        let activeModal = null;
        const centerEl = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        let cur = centerEl;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          const st = getComputedStyle(cur);
          const role = cur.getAttribute('role') || '';
          const isModalLike =
            role === 'dialog' ||
            role === 'alertdialog' ||
            cur.getAttribute('aria-modal') === 'true' ||
            (cur.tagName === 'DIALOG' && cur.open) ||
            ((st.position === 'fixed' || st.position === 'absolute') && Number(st.zIndex) >= 10 && cur.innerText && cur.innerText.trim().length > 10);
          if (isModalLike) {
            activeModal = cur;
            break;
          }
          cur = cur.parentElement;
        }

        const inModal = [];
        const onScreen = [];
        const offScreen = [];

        for (const el of document.querySelectorAll(sel)) {
          if (!isVisible(el)) continue;
          if (el.disabled && el.tagName !== 'BUTTON') continue;
          const r = el.getBoundingClientRect();
          const inViewport = r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
          if (inViewport) {
            if (!isClickableAt(el, r)) continue; // skip elements covered by modal backdrop/overlay
            if (activeModal && activeModal.contains(el)) inModal.push(el);
            else onScreen.push(el);
          } else {
            offScreen.push(el);
          }
        }

        // Prioritize: elements inside active modal -> unobstructed on-screen -> off-screen
        const ordered = activeModal
          ? [...inModal, ...onScreen, ...offScreen]
          : [...onScreen, ...offScreen];

        const out = [];
        let id = 0;
        for (const el of ordered) {
          if (out.length >= maxElements) break;
          const tag = el.tagName.toLowerCase();
          const type = el.getAttribute('type') || '';
          let labelText = '';
          if (el.id) {
            const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
            if (l) labelText = l.innerText;
          }
          if (!labelText && el.closest('label')) labelText = el.closest('label').innerText;
          const text = clean(el.innerText || el.value, 80) || undefined;
          const label = clean(labelText || el.getAttribute('aria-label') || el.getAttribute('title'), 60) || undefined;
          const placeholder = clean(el.getAttribute('placeholder'), 50) || undefined;
          const name = el.getAttribute('name') || undefined;
          const href = tag === 'a' ? clean(el.getAttribute('href'), 80) : undefined;
          // Skip empty decorative div/span elements that carry no text, label, or input meaning.
          if (!['input', 'textarea', 'select'].includes(tag) && !text && !label && !placeholder && !name && !href) {
            continue;
          }
          id += 1;
          el.setAttribute('data-wtb', String(id));
          const item = {
            id,
            tag,
            type: type || undefined,
            role: el.getAttribute('role') || undefined,
            inModal: activeModal && activeModal.contains(el) ? true : undefined,
            text,
            label,
            placeholder,
            name,
            href,
            value: ['input', 'textarea'].includes(tag) && type !== 'password' ? clean(el.value, 40) || undefined : undefined,
            checked: ['checkbox', 'radio'].includes(type) ? el.checked : undefined,
            disabled: el.disabled || undefined,
          };
          if (tag === 'select') {
            item.options = Array.from(el.options).slice(0, 15).map((o) => clean(o.text, 30));
            item.value = clean(el.options[el.selectedIndex]?.text, 30);
          }
          out.push(item);
        }

        const modalText = activeModal ? clean(activeModal.innerText, Math.floor(maxText * 0.6)) : '';
        const bodyText = clean(document.body ? document.body.innerText : '', modalText ? Math.floor(maxText * 0.4) : maxText);
        const text = modalText ? `[POPUP / MODAL ĐANG MỞ]: ${modalText}\n\n[TRANG CHÍNH]: ${bodyText}` : bodyText;
        return { elements: out, text, title: document.title, url: location.href };
      },
      { maxElements, maxText }
    );
  } catch (e) {
    data = { elements: [], text: '', title: '', url: page.url(), error: String(e.message || e) };
  }
  return data;
}

function formatSnapshot(snap) {
  const lines = snap.elements.map((e) => {
    const parts = [`[${e.id}]${e.inModal ? ' [MODAL]' : ''} <${e.tag}${e.type ? ' type=' + e.type : ''}${e.role ? ' role=' + e.role : ''}>`];
    if (e.text) parts.push(`"${e.text}"`);
    if (e.label) parts.push(`label="${e.label}"`);
    if (e.placeholder) parts.push(`placeholder="${e.placeholder}"`);
    if (e.name) parts.push(`name=${e.name}`);
    if (e.href) parts.push(`href=${e.href}`);
    if (e.value !== undefined) parts.push(`value="${e.value}"`);
    if (e.checked !== undefined) parts.push(`checked=${e.checked}`);
    if (e.options) parts.push(`options=[${e.options.join(' | ')}]`);
    if (e.disabled) parts.push('disabled');
    return parts.join(' ');
  });
  return `URL: ${snap.url}\nTITLE: ${snap.title}\n\nINTERACTIVE ELEMENTS:\n${lines.join('\n') || '(none)'}\n\nVISIBLE TEXT (truncated):\n${snap.text}`;
}

async function screenshot(page, quality = 45) {
  try {
    const buf = await page.screenshot({ type: 'jpeg', quality, fullPage: false, timeout: 10000 });
    return buf.toString('base64');
  } catch {
    return null;
  }
}

async function settle(page) {
  try {
    await page.waitForLoadState('domcontentloaded', { timeout: 8000 });
  } catch {}
  try {
    await page.waitForLoadState('networkidle', { timeout: 3000 });
  } catch {}
}

function resolveSecrets(text, secrets) {
  return String(text ?? '').replace(/\{\{\s*(USERNAME|PASSWORD)\s*\}\}/g, (_, k) =>
    k === 'USERNAME' ? secrets.username || '' : secrets.password || ''
  );
}

/**
 * Execute one action. Returns a human-readable description.
 * action: { type, id?, text?, url?, key?, value?, ms?, direction? }
 */
async function executeAction(page, action, secrets = {}) {
  const loc = (id) => page.locator(`[data-wtb="${Number(id)}"]`).first();
  switch (action.type) {
    case 'goto': {
      await page.goto(action.url, { waitUntil: 'domcontentloaded' });
      await settle(page);
      return `Mở ${action.url}`;
    }
    case 'click': {
      await loc(action.id).click({ timeout: 10000 });
      await settle(page);
      return `Click phần tử [${action.id}]`;
    }
    case 'fill': {
      const value = resolveSecrets(action.text, secrets);
      await loc(action.id).fill(value, { timeout: 10000 });
      const shown = /\{\{\s*PASSWORD\s*\}\}/.test(action.text || '') ? '••••••' : action.text;
      return `Nhập "${shown}" vào [${action.id}]`;
    }
    case 'select': {
      await loc(action.id).selectOption({ label: action.value }).catch(() => loc(action.id).selectOption(action.value));
      await settle(page);
      return `Chọn "${action.value}" tại [${action.id}]`;
    }
    case 'check': {
      await loc(action.id).setChecked(action.value !== false, { timeout: 10000 });
      return `${action.value === false ? 'Bỏ chọn' : 'Chọn'} [${action.id}]`;
    }
    case 'hover': {
      await loc(action.id).hover({ timeout: 10000 });
      return `Rê chuột lên [${action.id}]`;
    }
    case 'press': {
      await page.keyboard.press(action.key || 'Enter');
      await settle(page);
      return `Nhấn phím ${action.key || 'Enter'}`;
    }
    case 'scroll': {
      await page.mouse.wheel(0, action.direction === 'up' ? -600 : 600);
      await page.waitForTimeout(400);
      return `Cuộn ${action.direction === 'up' ? 'lên' : 'xuống'}`;
    }
    case 'back': {
      await page.goBack().catch(() => {});
      await settle(page);
      return 'Quay lại trang trước';
    }
    case 'wait': {
      const ms = Math.min(Math.max(Number(action.ms) || 1000, 200), 8000);
      await page.waitForTimeout(ms);
      return `Chờ ${ms}ms`;
    }
    default:
      throw new Error(`Hành động không hỗ trợ: ${action.type}`);
  }
}

module.exports = {
  launchBrowser,
  newContext,
  collectErrors,
  snapshot,
  formatSnapshot,
  screenshot,
  settle,
  executeAction,
  resolveSecrets,
};

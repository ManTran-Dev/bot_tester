// Deterministic (No-AI) page scanner, rule-based suite generator, and Playwright action runner.
// Zero LLM calls required — fast, free, and repeatable.
const B = require('./browser');

// ------------------------------------------------------------------ smart locator

function isCssSelector(s) {
  return /^[#.\[:]/.test(s) || s.includes('>') || /^xpath=/i.test(s) || /^css=/i.test(s);
}

async function resolveTarget(page, rawTarget, kind = 'any') {
  const target = String(rawTarget || '').trim();
  if (!target) throw new Error('Thiếu tên phần tử hoặc selector');

  if (isCssSelector(target)) {
    const loc = page.locator(target).first();
    if ((await loc.count()) > 0) return loc;
  }

  const re = new RegExp(target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const candidates = [];

  if (kind === 'input') {
    candidates.push(
      page.getByLabel(target, { exact: false }),
      page.getByPlaceholder(target, { exact: false }),
      page.locator(`input[name="${target}" i], textarea[name="${target}" i], input[id="${target}" i], textarea[id="${target}" i]`),
      page.getByRole('textbox', { name: re }),
      page.locator(`input[type="${target.toLowerCase()}"]`)
    );
  } else if (kind === 'select') {
    candidates.push(
      page.getByLabel(target, { exact: false }),
      page.locator(`select[name="${target}" i], select[id="${target}" i]`),
      page.getByRole('combobox', { name: re })
    );
  } else if (kind === 'click') {
    candidates.push(
      page.getByRole('button', { name: re }),
      page.getByRole('link', { name: re }),
      page.getByText(target, { exact: true }),
      page.getByText(target, { exact: false }),
      page.locator(`[aria-label*="${target.replace(/"/g, '\\"')}" i]`),
      page.locator(`[title*="${target.replace(/"/g, '\\"')}" i]`)
    );
  } else {
    candidates.push(
      page.getByLabel(target, { exact: false }),
      page.getByPlaceholder(target, { exact: false }),
      page.getByRole('button', { name: re }),
      page.getByRole('link', { name: re }),
      page.getByText(target, { exact: false }),
      page.locator(`[name="${target}" i], [id="${target}" i]`)
    );
  }

  for (const c of candidates) {
    try {
      const first = c.first();
      if ((await first.count()) > 0 && (await first.isVisible().catch(() => false))) {
        return first;
      }
    } catch {}
  }

  // Second pass: accept attached element even if partially scrolled out
  for (const c of candidates) {
    try {
      const first = c.first();
      if ((await first.count()) > 0) return first;
    } catch {}
  }

  throw new Error(`Không tìm thấy phần tử "${target}"`);
}

// ------------------------------------------------------------------ step parser

/**
 * Parse one human-readable No-AI step string into a structured action.
 * Supported:
 *   goto: https://...            | mở: ...
 *   fill: <target> = <value>     | nhập: <target> = <value>
 *   click: <target>              | bấm: <target>
 *   select: <target> = <value>   | chọn: <target> = <value>
 *   check: <target>              | uncheck: <target>
 *   press: Enter                 | phím: Enter
 *   assert_text: <text>          | kiểm tra chữ: <text>
 *   assert_no_text: <text>       | không có chữ: <text>
 *   assert_url: <substr>         | kiểm tra url: <substr>
 *   assert_visible: <target>     | kiểm tra hiện: <target>
 *   assert_no_errors             | không lỗi console
 *   assert_images                | kiểm tra ảnh
 *   wait: 1000                   | chờ: 1000
 *   scroll: down | up            | cuộn: down | up
 */
function parseStep(raw) {
  const line = String(raw || '').trim();
  if (!line) return null;

  const lower = line.toLowerCase();
  if (/^(assert_no_errors|no_errors|không lỗi console|khong loi console)$/i.test(lower)) {
    return { type: 'assert_no_errors', raw: line };
  }
  if (/^(assert_images|check_images|kiểm tra ảnh|kiem tra anh)$/i.test(lower)) {
    return { type: 'assert_images', raw: line };
  }

  const m = line.match(/^([^:：]+)[:：]\s*(.*)$/);
  if (!m) {
    return { type: 'unsupported', raw: line };
  }
  const cmd = m[1].trim().toLowerCase();
  const arg = m[2].trim();

  const splitKV = (s) => {
    const idx = s.indexOf('=');
    if (idx < 0) return [s.trim(), ''];
    return [s.slice(0, idx).trim(), s.slice(idx + 1).trim()];
  };

  if (['goto', 'open', 'mở', 'mo'].includes(cmd)) return { type: 'goto', url: arg, raw: line };
  if (['fill', 'type', 'nhập', 'nhap'].includes(cmd)) {
    const [target, value] = splitKV(arg);
    return { type: 'fill', target, value, raw: line };
  }
  if (['click', 'bấm', 'bam', 'nhấn nút'].includes(cmd)) return { type: 'click', target: arg, raw: line };
  if (['select', 'chọn', 'chon'].includes(cmd)) {
    const [target, value] = splitKV(arg);
    return { type: 'select', target, value, raw: line };
  }
  if (['check', 'tick'].includes(cmd)) return { type: 'check', target: arg, checked: true, raw: line };
  if (['uncheck', 'untick', 'bỏ chọn'].includes(cmd)) return { type: 'check', target: arg, checked: false, raw: line };
  if (['press', 'key', 'phím', 'phim'].includes(cmd)) return { type: 'press', key: arg || 'Enter', raw: line };
  if (['wait', 'chờ', 'cho'].includes(cmd)) return { type: 'wait', ms: Number(arg) || 1000, raw: line };
  if (['scroll', 'cuộn', 'cuon'].includes(cmd)) {
    return { type: 'scroll', direction: /up|lên|len/i.test(arg) ? 'up' : 'down', raw: line };
  }
  if (['assert_text', 'expect_text', 'kiểm tra chữ', 'kiem tra chu', 'thấy chữ', 'assert'].includes(cmd)) {
    return { type: 'assert_text', text: arg, raw: line };
  }
  if (['assert_no_text', 'không có chữ', 'khong co chu'].includes(cmd)) {
    return { type: 'assert_no_text', text: arg, raw: line };
  }
  if (['assert_url', 'expect_url', 'kiểm tra url', 'kiem tra url'].includes(cmd)) {
    return { type: 'assert_url', text: arg, raw: line };
  }
  if (['assert_visible', 'expect_visible', 'kiểm tra hiện', 'kiem tra hien'].includes(cmd)) {
    return { type: 'assert_visible', target: arg, raw: line };
  }

  return { type: 'unsupported', raw: line };
}

// ------------------------------------------------------------------ deterministic execution

async function runNoAiTestcase({ page, tc, startUrl, secrets, hooks, errors }) {
  const rawSteps = (tc.steps || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (!rawSteps.length) {
    return { status: 'blocked', actual: '', reason: 'Testcase chưa có bước nào.' };
  }

  let failMsg = null;
  let blockedMsg = null;
  let executed = 0;

  for (let idx = 0; idx < rawSteps.length; idx++) {
    if (hooks.isCancelled && hooks.isCancelled()) {
      return { status: 'blocked', actual: 'Đã hủy', reason: 'Lần chạy bị hủy bởi người dùng' };
    }
    const parsed = parseStep(rawSteps[idx]);
    if (!parsed) continue;
    executed += 1;

    const step = { i: executed, description: parsed.raw, ok: true, url: '' };
    try {
      switch (parsed.type) {
        case 'goto': {
          const url = parsed.url || startUrl;
          await page.goto(url, { waitUntil: 'domcontentloaded' });
          await B.settle(page);
          step.description = `Mở ${url}`;
          break;
        }
        case 'fill': {
          const loc = await resolveTarget(page, parsed.target, 'input');
          const value = B.resolveSecrets(parsed.value, secrets);
          await loc.scrollIntoViewIfNeeded().catch(() => {});
          await loc.fill(value, { timeout: 10000 });
          const shown = /\{\{\s*PASSWORD\s*\}\}/.test(parsed.value || '') ? '••••••' : parsed.value;
          step.description = `Nhập "${shown}" vào "${parsed.target}"`;
          break;
        }
        case 'click': {
          const loc = await resolveTarget(page, parsed.target, 'click');
          await loc.scrollIntoViewIfNeeded().catch(() => {});
          await loc.click({ timeout: 10000 });
          await B.settle(page);
          step.description = `Click "${parsed.target}"`;
          break;
        }
        case 'select': {
          const loc = await resolveTarget(page, parsed.target, 'select');
          await loc.selectOption({ label: parsed.value }).catch(() => loc.selectOption(parsed.value));
          await B.settle(page);
          step.description = `Chọn "${parsed.value}" tại "${parsed.target}"`;
          break;
        }
        case 'check': {
          const loc = await resolveTarget(page, parsed.target, 'any');
          await loc.setChecked(parsed.checked, { timeout: 10000 });
          step.description = `${parsed.checked ? 'Chọn' : 'Bỏ chọn'} "${parsed.target}"`;
          break;
        }
        case 'press': {
          await page.keyboard.press(parsed.key);
          await B.settle(page);
          step.description = `Nhấn phím ${parsed.key}`;
          break;
        }
        case 'scroll': {
          await page.mouse.wheel(0, parsed.direction === 'up' ? -600 : 600);
          await page.waitForTimeout(400);
          step.description = `Cuộn ${parsed.direction === 'up' ? 'lên' : 'xuống'}`;
          break;
        }
        case 'wait': {
          const ms = Math.min(Math.max(parsed.ms || 1000, 100), 10000);
          await page.waitForTimeout(ms);
          step.description = `Chờ ${ms}ms`;
          break;
        }
        case 'assert_text': {
          const bodyText = await page.evaluate(() => (document.body ? document.body.innerText : ''));
          if (!bodyText.toLowerCase().includes(parsed.text.toLowerCase())) {
            throw new Error(`Không thấy nội dung mong đợi: "${parsed.text}"`);
          }
          step.description = `Kiểm tra thấy chữ "${parsed.text}"`;
          break;
        }
        case 'assert_no_text': {
          const bodyText = await page.evaluate(() => (document.body ? document.body.innerText : ''));
          if (bodyText.toLowerCase().includes(parsed.text.toLowerCase())) {
            throw new Error(`Vẫn còn xuất hiện nội dung không mong muốn: "${parsed.text}"`);
          }
          step.description = `Kiểm tra không có chữ "${parsed.text}"`;
          break;
        }
        case 'assert_url': {
          const u = page.url();
          if (!u.toLowerCase().includes(parsed.text.toLowerCase())) {
            throw new Error(`URL hiện tại "${u}" không chứa "${parsed.text}"`);
          }
          step.description = `Kiểm tra URL chứa "${parsed.text}"`;
          break;
        }
        case 'assert_visible': {
          const loc = await resolveTarget(page, parsed.target, 'any');
          const vis = await loc.isVisible().catch(() => false);
          if (!vis) throw new Error(`Phần tử "${parsed.target}" không hiển thị`);
          step.description = `Kiểm tra "${parsed.target}" hiển thị`;
          break;
        }
        case 'assert_no_errors': {
          const fatal = (errors || []).filter((e) => e.type === 'pageerror' || (e.type === 'http' && /^5\d\d\b/.test(e.text || '')));
          if (fatal.length > 0) {
            throw new Error(`Phát hiện ${fatal.length} lỗi: ${fatal.map((e) => e.text).slice(0, 3).join('; ')}`);
          }
          step.description = 'Kiểm tra không có lỗi JS / HTTP 5xx';
          break;
        }
        case 'assert_images': {
          const broken = await page.evaluate(() =>
            Array.from(document.querySelectorAll('img'))
              .filter((img) => {
                const r = img.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && (!img.complete || img.naturalWidth === 0);
              })
              .map((img) => img.getAttribute('src') || img.getAttribute('alt') || '(img)')
              .slice(0, 10)
          );
          if (broken.length > 0) {
            throw new Error(`Có ${broken.length} ảnh không tải được: ${broken.join(', ')}`);
          }
          step.description = 'Kiểm tra tất cả ảnh hiển thị tải thành công';
          break;
        }
        default: {
          step.ok = false;
          blockedMsg = `Bước chưa đúng cú pháp Không AI: "${parsed.raw}". Hãy dùng dạng "click: ...", "fill: ô = giá trị", "assert_text: ...".`;
          step.error = blockedMsg;
        }
      }
    } catch (e) {
      step.ok = false;
      const msg = String(e.message || e).split('\n')[0].slice(0, 300);
      step.error = msg;
      if (parsed.type.startsWith('assert_')) failMsg = msg;
      else blockedMsg = msg;
    }

    step.url = page.url();
    const shot = await B.screenshot(page);
    await hooks.onStep(step, shot);

    if (failMsg || blockedMsg) break;
  }

  if (failMsg) return { status: 'failed', actual: failMsg, reason: 'Kiểm tra (assertion) không đạt.' };
  if (blockedMsg) return { status: 'blocked', actual: blockedMsg, reason: 'Không thực thi được bước này ở chế độ Không AI.' };

  return {
    status: 'passed',
    actual: `Hoàn tất ${executed}/${executed} bước thành công.`,
    reason: 'Tất cả bước và kiểm tra (Playwright thuần) đều đạt.',
  };
}

async function performLoginNoAi({ page, login, secrets, hooks, errors }) {
  await page.goto(login.loginUrl, { waitUntil: 'domcontentloaded' });
  await B.settle(page);
  const steps = [];
  let userSel = 'input[type="email"]';
  const foundUser = await page
    .evaluate(() => {
      const pw = document.querySelector('input[type="password"]');
      const scope = pw?.closest('form') || document;
      const u = scope.querySelector(
        'input[type="email"], input[name*="user" i], input[name*="email" i], input[name*="phone" i], input[type="text"], input:not([type])'
      );
      if (!u) return null;
      if (u.id) return `#${CSS.escape(u.id)}`;
      if (u.name) return `input[name="${u.name}"]`;
      if (u.type) return `input[type="${u.type}"]`;
      return 'input[type="text"]';
    })
    .catch(() => null);
  if (foundUser) userSel = foundUser;

  steps.push(`fill: ${userSel} = {{USERNAME}}`);
  steps.push(`fill: input[type="password"] = {{PASSWORD}}`);

  const submitSel = await page
    .evaluate(() => {
      const pw = document.querySelector('input[type="password"]');
      const scope = pw?.closest('form') || document;
      const btn = scope.querySelector('button[type="submit"], input[type="submit"], form button');
      if (btn?.id) return `#${CSS.escape(btn.id)}`;
      if (btn?.innerText?.trim()) return btn.innerText.trim().slice(0, 40);
      return null;
    })
    .catch(() => null);

  if (submitSel) steps.push(`click: ${submitSel}`);
  else steps.push('press: Enter');

  steps.push('wait: 1500');
  if (login.successText) {
    steps.push(`assert_text: ${login.successText}`);
  }

  const r = await runNoAiTestcase({
    page,
    tc: { id: '__login', title: 'Đăng nhập (Không AI)', steps },
    startUrl: login.loginUrl,
    secrets,
    hooks,
    errors,
  });

  if (r.status === 'passed' && !login.successText) {
    const stillHasPw = await page.locator('input[type="password"]').first().isVisible().catch(() => false);
    if (stillHasPw) {
      return { status: 'failed', actual: 'Vẫn còn hiển thị ô mật khẩu sau khi gửi.', reason: 'Có thể sai tài khoản/mật khẩu hoặc cần captcha/OTP.' };
    }
  }
  return r;
}

// ------------------------------------------------------------------ rule-based suite generator

async function generateSuiteNoAi({ page, url, login }) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await B.settle(page);

  const info = await page.evaluate(() => {
    const clean = (s, n = 60) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const title = clean(document.title, 100);
    const h1 = clean(document.querySelector('h1')?.innerText, 80);

    const isVis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden';
    };

    const getLabel = (el) => {
      if (el.id) {
        const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (l) return clean(l.innerText, 50);
      }
      const p = el.closest('label');
      if (p) return clean(p.innerText, 50);
      return clean(el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.getAttribute('name') || el.id, 50);
    };

    const forms = Array.from(document.querySelectorAll('form')).slice(0, 6).map((form) => {
      const inputs = Array.from(form.querySelectorAll('input, textarea, select'))
        .filter((el) => isVis(el) && !['hidden', 'submit', 'button', 'reset'].includes(el.type))
        .slice(0, 12)
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          type: el.type || 'text',
          name: el.getAttribute('name') || '',
          id: el.id || '',
          label: getLabel(el),
          required: el.required || el.hasAttribute('required'),
        }));
      const submit = form.querySelector('button[type="submit"], input[type="submit"], button');
      const submitText = submit ? clean(submit.innerText || submit.value, 40) : '';
      return { inputs, submitText };
    });

    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(isVis)
      .map((b) => clean(b.innerText || b.getAttribute('aria-label'), 40))
      .filter((t) => t && t.length >= 2);
    const uniqueButtons = Array.from(new Set(buttons)).slice(0, 8);

    const links = Array.from(document.querySelectorAll('a[href]'))
      .filter(isVis)
      .map((a) => ({ text: clean(a.innerText, 40), href: a.getAttribute('href') || '' }))
      .filter((l) => l.text && l.href && !l.href.startsWith('javascript:') && !l.href.startsWith('mailto:') && !l.href.startsWith('tel:'))
      .slice(0, 8);

    const hasSearch = Boolean(document.querySelector('input[type="search"], input[name*="search" i], input[placeholder*="tìm" i], input[placeholder*="search" i]'));
    const imgCount = document.querySelectorAll('img').length;

    return { title, h1, forms, buttons: uniqueButtons, links, hasSearch, imgCount };
  });

  const checklist = [];
  const testcases = [];
  const addCl = (category, item, priority = 'Trung bình') => {
    const id = `CL-${String(checklist.length + 1).padStart(2, '0')}`;
    checklist.push({ id, category, item, priority });
    return id;
  };
  const addTc = (data) => {
    const id = `TC-${String(testcases.length + 1).padStart(2, '0')}`;
    testcases.push({
      id,
      title: data.title,
      checklistIds: data.checklistIds || [],
      priority: data.priority || 'Trung bình',
      requiresLogin: Boolean(data.requiresLogin),
      preconditions: data.preconditions || '',
      testData: data.testData || '',
      steps: data.steps || [],
      expected: data.expected || '',
      enabled: true,
    });
  };

  // 1. Page load & health
  const clLoad = addCl('Hiệu năng', `Trang chủ "${info.title || url}" tải thành công, không lỗi JS hoặc HTTP 5xx`, 'Cao');
  const loadSteps = [`goto: ${url}`, 'wait: 1000', 'assert_no_errors'];
  if (info.h1) loadSteps.push(`assert_text: ${info.h1.slice(0, 40)}`);
  else if (info.title) loadSteps.push(`assert_text: ${info.title.slice(0, 40)}`);
  addTc({
    title: 'Trang tải thành công và không phát sinh lỗi JS/HTTP',
    checklistIds: [clLoad],
    priority: 'Cao',
    steps: loadSteps,
    expected: 'Hiển thị nội dung trang chính và không có lỗi pageerror / HTTP 5xx.',
  });

  // 2. Images
  if (info.imgCount > 0) {
    const clImg = addCl('Giao diện', `Tất cả hình ảnh (${info.imgCount} ảnh) tải và hiển thị đầy đủ`, 'Trung bình');
    addTc({
      title: 'Kiểm tra hình ảnh trên trang hiển thị không bị vỡ',
      checklistIds: [clImg],
      priority: 'Trung bình',
      steps: [`goto: ${url}`, 'wait: 1000', 'assert_images'],
      expected: 'Tất cả thẻ <img> đang hiển thị đều có naturalWidth > 0.',
    });
  }

  // 3. Login tests if enabled
  if (login?.enabled) {
    const clLoginOk = addCl('Xác thực', 'Đăng nhập thành công với tài khoản hợp lệ', 'Cao');
    const clLoginFail = addCl('Bảo mật', 'Từ chối đăng nhập khi nhập sai mật khẩu', 'Cao');
    const okSteps = [`goto: ${login.loginUrl || url}`, 'fill: input[type="email"], input[name*="user" i], input[name*="email" i], input[type="text"] = {{USERNAME}}', 'fill: input[type="password"] = {{PASSWORD}}', 'press: Enter', 'wait: 1500'];
    if (login.successText) okSteps.push(`assert_text: ${login.successText}`);
    addTc({
      title: 'Đăng nhập thành công với tài khoản đúng',
      checklistIds: [clLoginOk],
      priority: 'Cao',
      testData: '{{USERNAME}} / {{PASSWORD}}',
      steps: okSteps,
      expected: login.successText ? `Hiển thị "${login.successText}" sau khi đăng nhập.` : 'Đăng nhập thành công vào hệ thống.',
    });
    addTc({
      title: 'Đăng nhập thất bại khi nhập sai mật khẩu',
      checklistIds: [clLoginFail],
      priority: 'Cao',
      testData: '{{USERNAME}} / SaiMatKhau123!',
      steps: [
        `goto: ${login.loginUrl || url}`,
        'fill: input[type="email"], input[name*="user" i], input[name*="email" i], input[type="text"] = {{USERNAME}}',
        'fill: input[type="password"] = SaiMatKhau123!',
        'press: Enter',
        'wait: 1200',
        'assert_visible: input[type="password"]',
      ],
      expected: 'Hệ thống không cho vào trang trong và vẫn hiển thị ô mật khẩu.',
    });
  }

  // 4. Forms & validation
  info.forms.forEach((form, fi) => {
    if (!form.inputs.length) return;
    const isPasswordForm = form.inputs.some((i) => i.type === 'password');
    if (isPasswordForm && login?.enabled) return; // already covered above

    const clForm = addCl('Validation', `Form #${fi + 1} (${form.submitText || 'gửi'}) kiểm tra dữ liệu đầu vào`, 'Cao');
    const requiredInputs = form.inputs.filter((i) => i.required);
    if (requiredInputs.length > 0 && form.submitText) {
      addTc({
        title: `Form #${fi + 1}: Báo lỗi khi bỏ trống trường bắt buộc`,
        checklistIds: [clForm],
        priority: 'Cao',
        steps: [`goto: ${url}`, `click: ${form.submitText}`, 'wait: 500', 'assert_no_errors'],
        expected: 'Form không bị crash và hiển thị cảnh báo trường bắt buộc.',
      });
    }

    const fillSteps = [`goto: ${url}`];
    form.inputs.slice(0, 6).forEach((inp) => {
      const target = inp.label || inp.name || (inp.id ? `#${inp.id}` : `input[type="${inp.type}"]`);
      const sample =
        inp.type === 'email'
          ? 'test@example.com'
          : inp.type === 'password'
          ? '{{PASSWORD}}'
          : inp.type === 'number'
          ? '1'
          : inp.type === 'tel'
          ? '0901234567'
          : 'Dữ liệu kiểm thử';
      if (inp.tag === 'input' || inp.tag === 'textarea') {
        fillSteps.push(`fill: ${target} = ${sample}`);
      }
    });
    if (form.submitText) fillSteps.push(`click: ${form.submitText}`);
    fillSteps.push('wait: 1000', 'assert_no_errors');
    addTc({
      title: `Form #${fi + 1}: Điền dữ liệu mẫu và gửi thành công`,
      checklistIds: [clForm],
      priority: 'Trung bình',
      steps: fillSteps,
      expected: 'Gửi form không phát sinh lỗi JS/HTTP 5xx.',
    });
  });

  // 5. Search box
  if (info.hasSearch) {
    const clSearch = addCl('Chức năng', 'Ô tìm kiếm nhận từ khoá và trả kết quả không lỗi', 'Trung bình');
    addTc({
      title: 'Tìm kiếm từ khoá cơ bản từ trang chính',
      checklistIds: [clSearch],
      priority: 'Trung bình',
      steps: [
        `goto: ${url}`,
        'fill: input[type="search"], input[name*="search" i], input[placeholder*="tìm" i], input[placeholder*="search" i] = test',
        'press: Enter',
        'wait: 1200',
        'assert_no_errors',
      ],
      expected: 'Trang hiển thị kết quả hoặc thông báo không tìm thấy, không có lỗi hệ thống.',
    });
  }

  // 6. Main navigation links
  const uniqueLinks = [];
  const seenHref = new Set();
  for (const l of info.links) {
    if (seenHref.has(l.href)) continue;
    seenHref.add(l.href);
    uniqueLinks.push(l);
    if (uniqueLinks.length >= 4) break;
  }
  if (uniqueLinks.length > 0) {
    const clNav = addCl('Điều hướng', 'Các liên kết chính mở được trang đích, không lỗi 404/500', 'Trung bình');
    uniqueLinks.forEach((l) => {
      addTc({
        title: `Điều hướng tới liên kết "${l.text}"`,
        checklistIds: [clNav],
        priority: 'Thấp',
        steps: [`goto: ${url}`, `click: ${l.text}`, 'wait: 1000', 'assert_no_errors'],
        expected: `Mở được trang đích của "${l.text}" mà không gặp lỗi HTTP 4xx/5xx hay lỗi JS.`,
      });
    });
  }

  // 7. Extra checklist reminders for manual QA
  addCl('Giao diện', 'Kiểm tra bố cục hiển thị tốt trên desktop (1280px) và mobile (390px)', 'Thấp');
  addCl('Bảo mật', 'Đảm bảo trang sử dụng HTTPS và không để lộ thông tin nhạy cảm trên URL', 'Trung bình');

  return {
    summary: `Quét tự động (Không AI) phát hiện: ${info.forms.length} form, ${info.buttons.length} nút, ${info.links.length} liên kết, ${info.imgCount} ảnh${info.hasSearch ? ', có ô tìm kiếm' : ''}.`,
    checklist,
    testcases,
  };
}

module.exports = { parseStep, runNoAiTestcase, performLoginNoAi, generateSuiteNoAi };

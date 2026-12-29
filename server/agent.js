// AI agent logic: generating checklists/testcases and executing testcases in a browser.
const { completeJson } = require('./llm');
const B = require('./browser');

const LANG_NOTE = 'Write all human-readable text (titles, steps, reasons) in Vietnamese.';

// ---------------------------------------------------------------- generation

const GEN_SYSTEM = `You are a senior QA engineer. You design practical manual/automatable test suites for web applications.
Given a target web page (its structure and visible text) and a test scenario written by the user, produce:
1. a CHECKLIST: concise verification points grouped by category (Giao diện, Chức năng, Validation, Điều hướng, Bảo mật, Hiệu năng, Khả năng truy cập...).
2. TESTCASES: concrete, executable testcases that an automated browser agent can follow step by step.
Rules:
- Cover the happy path first, then negative/edge cases (empty fields, invalid formats, boundary values, wrong credentials...).
- Each step must be a single concrete UI action or check the agent can perform on the website ("Nhập 'abc' vào ô Email", "Bấm nút Đăng nhập", "Kiểm tra hiển thị thông báo lỗi").
- "expected" must be observable on screen (visible text, item shown in cart, count changed, element visible...). NEVER guess or hardcode URL paths (like "/cart" or "/checkout") unless that exact path was observed in PAGE ANALYSIS.
- When a testcase depends on prior state (e.g. viewing/updating/removing a product in cart), write that clearly in "preconditions" (e.g. "Đã có ít nhất 1 sản phẩm trong giỏ hàng").
- When a test needs the account credentials, write the literal placeholders {{USERNAME}} and {{PASSWORD}} (never invent real credentials).
- Set requiresLogin=true if the testcase must start from an already-logged-in session; false if it tests login itself or public pages.
- Use ids CL-01, CL-02... and TC-01, TC-02...; link testcases to checklist ids.
- Produce between 6 and 20 testcases depending on scenario size.
${LANG_NOTE}
Return JSON exactly in this shape:
{"summary": string,
 "checklist": [{"id": string, "category": string, "item": string, "priority": "Cao"|"Trung bình"|"Thấp"}],
 "testcases": [{"id": string, "title": string, "checklistIds": [string], "priority": "Cao"|"Trung bình"|"Thấp",
   "requiresLogin": boolean, "preconditions": string, "testData": string, "steps": [string], "expected": string}]}`;

async function generateSuite({ llm, url, scenario, pageSnapshot, loginEnabled, existing }) {
  const user = `TARGET URL: ${url}
LOGIN AVAILABLE FOR THE BOT: ${loginEnabled ? 'yes (use {{USERNAME}} / {{PASSWORD}} placeholders)' : 'no'}

TEST SCENARIO FROM THE USER:
${scenario || '(no scenario given — infer the main features of the page and test them)'}

${existing ? `EXISTING TESTCASES (keep their intent; add what is missing):\n${existing}\n\n` : ''}PAGE ANALYSIS:
${pageSnapshot}`;
  const out = await completeJson(llm, { system: GEN_SYSTEM, user, maxTokens: 8000 });
  const checklist = (Array.isArray(out.checklist) ? out.checklist : []).map((c, i) => ({
    id: String(c.id || `CL-${String(i + 1).padStart(2, '0')}`),
    category: String(c.category || 'Chức năng'),
    item: String(c.item || ''),
    priority: String(c.priority || 'Trung bình'),
  }));
  const testcases = (Array.isArray(out.testcases) ? out.testcases : []).map((t, i) => ({
    id: String(t.id || `TC-${String(i + 1).padStart(2, '0')}`),
    title: String(t.title || ''),
    checklistIds: Array.isArray(t.checklistIds) ? t.checklistIds.map(String) : [],
    priority: String(t.priority || 'Trung bình'),
    requiresLogin: Boolean(t.requiresLogin) && Boolean(loginEnabled),
    preconditions: String(t.preconditions || ''),
    testData: String(t.testData || ''),
    steps: Array.isArray(t.steps) ? t.steps.map(String) : String(t.steps || '').split('\n').filter(Boolean),
    expected: String(t.expected || ''),
    enabled: true,
  }));
  return { summary: String(out.summary || ''), checklist, testcases };
}

// ---------------------------------------------------------------- execution

const RUN_SYSTEM = `You are an automated QA agent controlling a real web browser to execute ONE testcase.
At each turn you receive the testcase, the history of actions you already did, and the current page
(interactive elements are listed as [id] <tag> ...; refer to elements ONLY by these ids).
Decide the single next action, or finish when you can judge the result.

Available actions (JSON):
 {"type":"goto","url":"https://..."}
 {"type":"click","id":3}
 {"type":"fill","id":5,"text":"value"}          (use {{USERNAME}} / {{PASSWORD}} placeholders for credentials)
 {"type":"select","id":7,"value":"option label"}
 {"type":"check","id":8,"value":true}
 {"type":"hover","id":2}
 {"type":"press","key":"Enter"}
 {"type":"scroll","direction":"down"|"up"}
 {"type":"back"}
 {"type":"wait","ms":1500}

Finish with:
 {"done":{"status":"passed"|"failed"|"blocked","actual":"what actually happened","reason":"why"}}
- "passed": every expected result was observed.
- "failed": the application behaves differently from the expected result (this is a BUG in the app).
- "blocked": you could not execute the steps (element missing, page crash, unclear testcase, captcha...).
- THINK LIKE A REAL HUMAN QA TESTER:
  1. You continue in the SAME browser tab from the previous testcase (keeping cart, cookies, and SPA state). To return to home or open cart, prefer clicking in-page buttons/links (e.g. "Trang chủ", "Quay lại trang chủ", "Giỏ hàng") rather than "goto", because full page reloads can wipe SPA in-memory state.
  2. Check PRECONDITIONS first! If the testcase requires prior state (e.g. "Đã có sản phẩm trong giỏ hàng") and the current page does NOT yet satisfy it (e.g. cart shows 0 or is empty), PERFORM THE SETUP FIRST (e.g. add a product to cart) and then verify the testcase. Never report "failed" simply because you skipped setting up the precondition.
  3. When a popup/modal is open ([MODAL] elements), interact with elements inside the modal first (e.g. choose variant, click "Thêm vào giỏ" / confirm) rather than clicking background elements.
  4. Judge by REAL functional outcome, NOT rigid guessed URL slugs or exact English words (e.g. if the expected text mentions "/cart" but the Vietnamese site opens "/gio-hang" and displays the cart items properly, that is PASSED).
  5. Ignore unrelated background network/console errors (e.g. analytics/tracking 405/404) unless the testcase specifically checks console/network errors.
Be strict on real bugs, fair on real behavior. Do not repeat the same failing action more than twice.
${LANG_NOTE}
Respond JSON only: {"thought":"short reasoning","action":{...}} or {"thought":"...","done":{...}}`;

function tcToText(tc) {
  return `ID: ${tc.id}
TITLE: ${tc.title}
PRECONDITIONS: ${tc.preconditions || '-'}
TEST DATA: ${tc.testData || '-'}
STEPS:
${(tc.steps || []).map((s, i) => `  ${i + 1}. ${s}`).join('\n')}
EXPECTED RESULT: ${tc.expected}`;
}

/**
 * Run an agent loop until done or limits reached.
 * hooks: { onStep(step, screenshotBase64), isCancelled() }
 */
async function runAgentLoop({ page, llm, goalText, secrets, maxSteps = 18, useVision = false, hooks, errors }) {
  const history = [];
  let lastError = null;
  for (let i = 1; i <= maxSteps; i++) {
    if (hooks.isCancelled && hooks.isCancelled()) {
      return { status: 'blocked', actual: 'Đã hủy', reason: 'Lần chạy bị hủy bởi người dùng' };
    }
    const snap = await B.snapshot(page, { maxElements: 70, maxText: 1200 });
    const shot = useVision ? await B.screenshot(page, 40) : null;
    const recentErrors = errors.slice(-5).map((e) => `${e.type}: ${e.text}`).join('\n');
    const user = `${goalText}

HISTORY:
${history.map((h) => `${h.i}. ${h.description}${h.error ? ' -> ERROR: ' + h.error : ' -> ok'}`).join('\n') || '(nothing yet)'}
${lastError ? `\nLAST ACTION FAILED: ${lastError}\n` : ''}${recentErrors ? `\nBROWSER ERRORS SO FAR:\n${recentErrors}\n` : ''}
CURRENT PAGE (step ${i}/${maxSteps}):
${B.formatSnapshot(snap)}`;

    let decision;
    try {
      decision = await completeJson(llm, { system: RUN_SYSTEM, user, imageBase64: shot, maxTokens: 1200 });
    } catch (e) {
      return { status: 'blocked', actual: '', reason: 'Lỗi gọi AI: ' + e.message };
    }

    if (decision.done) {
      const d = decision.done;
      const status = ['passed', 'failed', 'blocked'].includes(d.status) ? d.status : 'blocked';
      const finalShot = await B.screenshot(page);
      await hooks.onStep(
        { i, description: 'Kết luận', thought: String(decision.thought || ''), ok: true, url: page.url(), final: true },
        finalShot
      );
      return { status, actual: String(d.actual || ''), reason: String(d.reason || '') };
    }

    const action = decision.action || {};
    const step = { i, thought: String(decision.thought || ''), action, url: '', ok: true };
    try {
      step.description = await B.executeAction(page, action, secrets);
      lastError = null;
    } catch (e) {
      step.ok = false;
      step.description = `${action.type || '?'} ${action.id ? '[' + action.id + ']' : ''}`.trim();
      step.error = String(e.message || e).split('\n')[0].slice(0, 300);
      lastError = step.error;
    }
    step.url = page.url();
    if (step.action && step.action.type === 'fill' && /\{\{\s*PASSWORD/.test(step.action.text || '')) {
      step.action = { ...step.action, text: '{{PASSWORD}}' };
    }
    history.push(step);
    const shotAfter = await B.screenshot(page);
    await hooks.onStep(step, shotAfter);
  }
  return { status: 'blocked', actual: '', reason: `Vượt quá ${maxSteps} bước mà chưa kết luận được` };
}

async function runTestcase({ page, llm, tc, startUrl, secrets, useVision, hooks, errors, maxSteps }) {
  const goalText = `START URL: ${startUrl}
TESTCASE TO EXECUTE:
${tcToText(tc)}`;
  return runAgentLoop({ page, llm, goalText, secrets, useVision, hooks, errors, maxSteps });
}

async function performLogin({ page, llm, login, secrets, useVision, hooks, errors }) {
  const goalText = `GOAL: Log in to the website.
LOGIN PAGE: ${login.loginUrl}
Use {{USERNAME}} for the username/email field and {{PASSWORD}} for the password field.
${login.hint ? 'EXTRA INSTRUCTIONS FROM THE USER: ' + login.hint + '\n' : ''}${
    login.successText ? `Login succeeded when the page shows: "${login.successText}".\n` : ''
  }Finish with status "passed" once you are clearly logged in, "failed" if the site rejects the credentials, "blocked" if impossible (captcha, OTP...).`;
  await page.goto(login.loginUrl, { waitUntil: 'domcontentloaded' });
  await B.settle(page);
  return runAgentLoop({ page, llm, goalText, secrets, useVision, hooks, errors, maxSteps: 12 });
}

module.exports = { generateSuite, runTestcase, performLogin, tcToText };

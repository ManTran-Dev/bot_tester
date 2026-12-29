// WebTest Bot — API server (Express + Firebase Admin + Playwright).
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const firebaseConfig = require('./firebase-applet-config.json');
const B = require('./server/browser');
const { generateSuite, runTestcase, performLogin } = require('./server/agent');
const { generateSuiteNoAi, runNoAiTestcase, performLoginNoAi } = require('./server/noai');
const { complete, DEFAULT_BASE_URLS } = require('./server/llm');

const adminApp = initializeApp({ projectId: firebaseConfig.projectId });
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);
const auth = getAuth(adminApp);

const app = express();
app.use(express.json({ limit: '2mb' }));

// ------------------------------------------------------------------ helpers

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const teamRef = (teamId) => db.collection('teams').doc(teamId);
const secretRef = (teamId) => db.collection('teamSecrets').doc(teamId);
const projectRef = (teamId, projectId) => teamRef(teamId).collection('projects').doc(projectId);

function newId(prefix = '') {
  return prefix + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function str(v, max = 2000) {
  return String(v ?? '').slice(0, max);
}

function normEmail(e) {
  return String(e || '').trim().toLowerCase();
}

function isHttpUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'http:' || x.protocol === 'https:';
  } catch {
    return false;
  }
}

async function requireUser(req, _res, next) {
  try {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token) throw new HttpError(401, 'Bạn cần đăng nhập');
    const decoded = await auth.verifyIdToken(token);
    req.user = {
      uid: decoded.uid,
      email: normEmail(decoded.email),
      emailVerified: Boolean(decoded.email_verified),
      name: decoded.name || decoded.email || 'Người dùng',
      picture: decoded.picture || '',
    };
    next();
  } catch (e) {
    next(e instanceof HttpError ? e : new HttpError(401, 'Phiên đăng nhập không hợp lệ'));
  }
}

async function loadTeam(req, { owner = false } = {}) {
  const snap = await teamRef(req.params.teamId).get();
  if (!snap.exists) throw new HttpError(404, 'Không tìm thấy nhóm');
  const team = snap.data();
  if (!team.memberIds?.includes(req.user.uid)) throw new HttpError(403, 'Bạn không thuộc nhóm này');
  if (owner && team.ownerId !== req.user.uid) throw new HttpError(403, 'Chỉ chủ nhóm mới làm được việc này');
  return team;
}

async function loadProject(req) {
  const snap = await projectRef(req.params.teamId, req.params.projectId).get();
  if (!snap.exists) throw new HttpError(404, 'Không tìm thấy dự án');
  return snap.data();
}

async function loadLlm(teamId) {
  const s = await secretRef(teamId).get();
  const llm = s.exists ? s.data().llm : null;
  if (!llm || !llm.model) throw new HttpError(400, 'Nhóm chưa cấu hình AI. Vào mục "Cài đặt AI" để chọn nhà cung cấp và model.');
  return llm;
}

async function loadProjectSecrets(teamId, projectId, project) {
  const s = await secretRef(teamId).get();
  const password = s.exists ? s.data().projects?.[projectId]?.password || '' : '';
  return { username: project.login?.username || '', password };
}

function sanitizeChecklist(list) {
  return (Array.isArray(list) ? list : []).slice(0, 300).map((c, i) => ({
    id: str(c.id || `CL-${String(i + 1).padStart(2, '0')}`, 40),
    category: str(c.category, 80),
    item: str(c.item, 1000),
    priority: str(c.priority || 'Trung bình', 30),
  }));
}

function sanitizeTestcases(list) {
  return (Array.isArray(list) ? list : []).slice(0, 200).map((t, i) => ({
    id: str(t.id || `TC-${String(i + 1).padStart(2, '0')}`, 40),
    title: str(t.title, 300),
    checklistIds: (Array.isArray(t.checklistIds) ? t.checklistIds : String(t.checklistIds || '').split(/[,\s]+/))
      .filter(Boolean)
      .slice(0, 30)
      .map((x) => str(x, 40)),
    priority: str(t.priority || 'Trung bình', 30),
    requiresLogin: Boolean(t.requiresLogin),
    preconditions: str(t.preconditions, 1000),
    testData: str(t.testData, 1000),
    steps: (Array.isArray(t.steps) ? t.steps : String(t.steps || '').split('\n'))
      .map((s) => str(s, 500).trim())
      .filter(Boolean)
      .slice(0, 40),
    expected: str(t.expected, 1500),
    enabled: t.enabled !== false,
  }));
}

function publicLlm(llm) {
  if (!llm) return null;
  return {
    provider: llm.provider,
    baseUrl: llm.baseUrl || '',
    model: llm.model,
    useVision: Boolean(llm.useVision),
    hasKey: Boolean(llm.apiKey),
    keyHint: llm.apiKey ? '••••' + String(llm.apiKey).slice(-4) : '',
  };
}

// ------------------------------------------------------------------ team & membership

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// Ensures the user has at least one team and accepts pending email invitations.
app.post(
  '/api/me',
  requireUser,
  wrap(async (req, res) => {
    const { uid, email, emailVerified, name, picture } = req.user;
    const memberInfo = { email, name: str(name, 120), picture: str(picture, 500) };

    if (email && emailVerified) {
      const invited = await db.collection('teams').where('inviteEmails', 'array-contains', email).limit(20).get();
      for (const d of invited.docs) {
        await d.ref.update({
          inviteEmails: FieldValue.arrayRemove(email),
          memberIds: FieldValue.arrayUnion(uid),
          [`members.${uid}`]: { ...memberInfo, role: 'member', joinedAt: Date.now() },
        });
      }
    }

    const mine = await db.collection('teams').where('memberIds', 'array-contains', uid).limit(50).get();
    if (mine.empty) {
      const teamId = newId('t_');
      await teamRef(teamId).set({
        name: `Nhóm của ${str(name, 60)}`,
        ownerId: uid,
        memberIds: [uid],
        members: { [uid]: { ...memberInfo, role: 'owner', joinedAt: Date.now() } },
        inviteEmails: [],
        llm: null,
        createdAt: Date.now(),
      });
    } else {
      // keep profile info fresh
      await Promise.all(
        mine.docs.map((d) => {
          const m = d.data().members?.[uid];
          if (m && (m.name !== memberInfo.name || m.picture !== memberInfo.picture)) {
            return d.ref.update({ [`members.${uid}.name`]: memberInfo.name, [`members.${uid}.picture`]: memberInfo.picture });
          }
          return null;
        })
      );
    }
    res.json({ ok: true });
  })
);

app.post(
  '/api/teams',
  requireUser,
  wrap(async (req, res) => {
    const name = str(req.body.name, 80).trim();
    if (!name) throw new HttpError(400, 'Tên nhóm không được trống');
    const { uid, email } = req.user;
    const teamId = newId('t_');
    await teamRef(teamId).set({
      name,
      ownerId: uid,
      memberIds: [uid],
      members: { [uid]: { email, name: str(req.user.name, 120), picture: str(req.user.picture, 500), role: 'owner', joinedAt: Date.now() } },
      inviteEmails: [],
      llm: null,
      createdAt: Date.now(),
    });
    res.json({ teamId });
  })
);

app.patch(
  '/api/teams/:teamId',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req, { owner: true });
    const name = str(req.body.name, 80).trim();
    if (!name) throw new HttpError(400, 'Tên nhóm không được trống');
    await teamRef(req.params.teamId).update({ name });
    res.json({ ok: true });
  })
);

app.post(
  '/api/teams/:teamId/invites',
  requireUser,
  wrap(async (req, res) => {
    const team = await loadTeam(req, { owner: true });
    const email = normEmail(req.body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Email không hợp lệ');
    if (Object.values(team.members || {}).some((m) => m.email === email)) throw new HttpError(400, 'Người này đã ở trong nhóm');
    await teamRef(req.params.teamId).update({ inviteEmails: FieldValue.arrayUnion(email) });
    res.json({ ok: true });
  })
);

app.delete(
  '/api/teams/:teamId/invites/:email',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req, { owner: true });
    await teamRef(req.params.teamId).update({ inviteEmails: FieldValue.arrayRemove(normEmail(req.params.email)) });
    res.json({ ok: true });
  })
);

app.delete(
  '/api/teams/:teamId/members/:uid',
  requireUser,
  wrap(async (req, res) => {
    const team = await loadTeam(req);
    const target = req.params.uid;
    const self = target === req.user.uid;
    if (!self && team.ownerId !== req.user.uid) throw new HttpError(403, 'Chỉ chủ nhóm mới xoá được thành viên');
    if (target === team.ownerId) throw new HttpError(400, 'Không thể xoá chủ nhóm');
    await teamRef(req.params.teamId).update({
      memberIds: FieldValue.arrayRemove(target),
      [`members.${target}`]: FieldValue.delete(),
    });
    res.json({ ok: true });
  })
);

// ------------------------------------------------------------------ AI settings

app.put(
  '/api/teams/:teamId/llm',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req, { owner: true });
    const provider = ['openai', 'gemini', 'anthropic'].includes(req.body.provider) ? req.body.provider : 'openai';
    const baseUrl = str(req.body.baseUrl, 300).trim();
    if (baseUrl && !isHttpUrl(baseUrl)) throw new HttpError(400, 'Base URL không hợp lệ');
    const model = str(req.body.model, 120).trim();
    if (!model) throw new HttpError(400, 'Cần nhập tên model');
    const prev = (await secretRef(req.params.teamId).get()).data()?.llm || {};
    const apiKey = req.body.apiKey === undefined || req.body.apiKey === null ? prev.apiKey || '' : str(req.body.apiKey, 500).trim();
    const llm = { provider, baseUrl, model, apiKey, useVision: Boolean(req.body.useVision) };
    await secretRef(req.params.teamId).set({ llm }, { merge: true });
    await teamRef(req.params.teamId).update({ llm: publicLlm(llm) });
    res.json({ ok: true, llm: publicLlm(llm) });
  })
);

app.post(
  '/api/teams/:teamId/llm/test',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req);
    const llm = await loadLlm(req.params.teamId);
    const t = Date.now();
    const text = await complete(llm, {
      system: 'You are a connectivity check.',
      user: 'Reply with the JSON {"ok": true, "message": "Xin chào"}',
      json: true,
      maxTokens: 60,
    });
    res.json({ ok: true, ms: Date.now() - t, reply: text.slice(0, 200) });
  })
);

app.get('/api/llm/defaults', (_req, res) => res.json(DEFAULT_BASE_URLS));

// ------------------------------------------------------------------ projects

function readLoginBody(body) {
  const l = body.login || {};
  const enabled = Boolean(l.enabled);
  const loginUrl = str(l.loginUrl, 1000).trim();
  if (enabled && !isHttpUrl(loginUrl)) throw new HttpError(400, 'URL trang đăng nhập không hợp lệ');
  return {
    enabled,
    loginUrl,
    username: str(l.username, 200),
    hint: str(l.hint, 1000),
    successText: str(l.successText, 200),
  };
}

app.post(
  '/api/teams/:teamId/projects',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req);
    const name = str(req.body.name, 120).trim();
    const url = str(req.body.url, 1000).trim();
    if (!name) throw new HttpError(400, 'Tên dự án không được trống');
    if (!isHttpUrl(url)) throw new HttpError(400, 'URL cần kiểm thử không hợp lệ (phải bắt đầu bằng http:// hoặc https://)');
    const login = readLoginBody(req.body);
    const password = str(req.body.login?.password, 500);
    const projectId = newId('p_');
    await projectRef(req.params.teamId, projectId).set({
      name,
      url,
      scenario: str(req.body.scenario, 10000),
      login: { ...login, hasPassword: Boolean(password) },
      summary: '',
      checklist: [],
      testcases: [],
      createdAt: Date.now(),
      createdBy: { uid: req.user.uid, name: req.user.name },
      updatedAt: Date.now(),
      updatedBy: { uid: req.user.uid, name: req.user.name },
      lastRun: null,
    });
    if (password) {
      await secretRef(req.params.teamId).set({ projects: { [projectId]: { password } } }, { merge: true });
    }
    res.json({ projectId });
  })
);

app.put(
  '/api/teams/:teamId/projects/:projectId',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req);
    const project = await loadProject(req);
    const name = str(req.body.name, 120).trim();
    const url = str(req.body.url, 1000).trim();
    if (!name) throw new HttpError(400, 'Tên dự án không được trống');
    if (!isHttpUrl(url)) throw new HttpError(400, 'URL cần kiểm thử không hợp lệ');
    const login = readLoginBody(req.body);
    let hasPassword = Boolean(project.login?.hasPassword);
    const pw = req.body.login?.password;
    if (typeof pw === 'string' && pw.length > 0) {
      await secretRef(req.params.teamId).set({ projects: { [req.params.projectId]: { password: str(pw, 500) } } }, { merge: true });
      hasPassword = true;
    } else if (req.body.login?.clearPassword) {
      await secretRef(req.params.teamId).set({ projects: { [req.params.projectId]: { password: '' } } }, { merge: true });
      hasPassword = false;
    }
    await projectRef(req.params.teamId, req.params.projectId).update({
      name,
      url,
      scenario: str(req.body.scenario, 10000),
      login: { ...login, hasPassword },
      updatedAt: Date.now(),
      updatedBy: { uid: req.user.uid, name: req.user.name },
    });
    res.json({ ok: true });
  })
);

app.delete(
  '/api/teams/:teamId/projects/:projectId',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req);
    const ref = projectRef(req.params.teamId, req.params.projectId);
    await db.recursiveDelete(ref);
    await secretRef(req.params.teamId).set({ projects: { [req.params.projectId]: FieldValue.delete() } }, { merge: true });
    res.json({ ok: true });
  })
);

app.put(
  '/api/teams/:teamId/projects/:projectId/suite',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req);
    await loadProject(req);
    const checklist = sanitizeChecklist(req.body.checklist);
    const testcases = sanitizeTestcases(req.body.testcases);
    await projectRef(req.params.teamId, req.params.projectId).update({
      checklist,
      testcases,
      updatedAt: Date.now(),
      updatedBy: { uid: req.user.uid, name: req.user.name },
    });
    res.json({ ok: true });
  })
);

// ------------------------------------------------------------------ AI generation

let activeJobs = 0;
const MAX_JOBS = 2;

function acquireJob() {
  if (activeJobs >= MAX_JOBS) throw new HttpError(429, 'Bot đang bận chạy tác vụ khác. Vui lòng thử lại sau ít phút.');
  activeJobs += 1;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      activeJobs -= 1;
    }
  };
}

app.post(
  '/api/teams/:teamId/projects/:projectId/generate',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req);
    const project = await loadProject(req);
    const engine = req.body.engine === 'noai' ? 'noai' : 'ai';
    const llm = engine === 'noai' ? null : await loadLlm(req.params.teamId);
    const mode = req.body.mode === 'append' ? 'append' : 'replace';
    const release = acquireJob();
    let browser;
    try {
      browser = await B.launchBrowser();
      const ctx = await B.newContext(browser);
      const page = await ctx.newPage();
      const errors = B.collectErrors(page);
      let suite;
      if (engine === 'noai') {
        if (project.login?.enabled) {
          const secrets = await loadProjectSecrets(req.params.teamId, req.params.projectId, project);
          await performLoginNoAi({ page, login: project.login, secrets, errors, hooks: { onStep: async () => {} } }).catch(() => {});
        }
        suite = await generateSuiteNoAi({ page, url: project.url, login: project.login });
      } else {
        let loginNote = '';
        if (project.login?.enabled) {
          const secrets = await loadProjectSecrets(req.params.teamId, req.params.projectId, project);
          const r = await performLogin({ page, llm, login: project.login, secrets, useVision: false, errors, hooks: { onStep: async () => {} } });
          loginNote = r.status === 'passed' ? 'Bot đã đăng nhập thành công trước khi phân tích trang.' : `Bot không đăng nhập được (${r.reason}).`;
        }
        await page.goto(project.url, { waitUntil: 'domcontentloaded' });
        await B.settle(page);
        const snap = await B.snapshot(page, { maxElements: 150, maxText: 5000 });
        const existing =
          mode === 'append' && project.testcases?.length
            ? project.testcases.map((t) => `${t.id}: ${t.title}`).join('\n')
            : '';
        suite = await generateSuite({
          llm,
          url: project.url,
          scenario: project.scenario,
          pageSnapshot: B.formatSnapshot(snap) + (loginNote ? `\n\nNOTE: ${loginNote}` : ''),
          loginEnabled: Boolean(project.login?.enabled),
          existing,
        });
      }
      let checklist = suite.checklist;
      let testcases = suite.testcases;
      if (mode === 'append') {
        const takenCl = new Set((project.checklist || []).map((c) => c.id));
        const takenTc = new Set((project.testcases || []).map((t) => t.id));
        let nCl = (project.checklist || []).length;
        let nTc = (project.testcases || []).length;
        const clMap = {};
        const newCl = checklist.map((c) => {
          let id = c.id;
          while (takenCl.has(id)) id = `CL-${String(++nCl).padStart(2, '0')}`;
          takenCl.add(id);
          clMap[c.id] = id;
          return { ...c, id };
        });
        const newTc = testcases.map((t) => {
          let id = t.id;
          while (takenTc.has(id)) id = `TC-${String(++nTc).padStart(2, '0')}`;
          takenTc.add(id);
          return { ...t, id, checklistIds: t.checklistIds.map((x) => clMap[x] || x) };
        });
        checklist = [...(project.checklist || []), ...newCl];
        testcases = [...(project.testcases || []), ...newTc];
      }
      checklist = sanitizeChecklist(checklist);
      testcases = sanitizeTestcases(testcases);
      await projectRef(req.params.teamId, req.params.projectId).update({
        summary: str(suite.summary, 3000),
        checklist,
        testcases,
        updatedAt: Date.now(),
        updatedBy: { uid: req.user.uid, name: req.user.name + (engine === 'noai' ? ' (Không AI)' : ' (AI)') },
      });
      res.json({ ok: true, count: { checklist: checklist.length, testcases: testcases.length } });
    } finally {
      release();
      if (browser) await browser.close().catch(() => {});
    }
  })
);

// ------------------------------------------------------------------ test runs

const cancelled = new Set();
const activeRuns = new Map(); // runId -> { closeBrowser: () => Promise<void> }

app.post(
  '/api/teams/:teamId/projects/:projectId/runs/:runId/cancel',
  requireUser,
  wrap(async (req, res) => {
    const { teamId, projectId, runId } = req.params;
    await loadTeam(req);
    cancelled.add(runId);

    const active = activeRuns.get(runId);
    if (active) {
      active.closeBrowser().catch(() => {});
    }

    const rRef = projectRef(teamId, projectId).collection('runs').doc(runId);
    const snap = await rRef.get();
    if (snap.exists && snap.data().status === 'running') {
      await rRef.update({ status: 'cancelled', finishedAt: Date.now(), current: null });
      await projectRef(teamId, projectId).update({
        lastRun: { id: runId, status: 'cancelled', totals: snap.data().totals || {}, at: Date.now() },
      }).catch(() => {});
    }
    res.json({ ok: true });
  })
);

app.post(
  '/api/teams/:teamId/projects/:projectId/runs',
  requireUser,
  wrap(async (req, res) => {
    const { teamId, projectId } = req.params;
    await loadTeam(req);
    const project = await loadProject(req);
    const engine = req.body.engine === 'noai' ? 'noai' : 'ai';
    const llm = engine === 'noai' ? null : await loadLlm(teamId);
    const wanted = Array.isArray(req.body.testcaseIds) ? new Set(req.body.testcaseIds.map(String)) : null;
    const testcases = (project.testcases || []).filter((t) => (wanted ? wanted.has(t.id) : t.enabled !== false));
    if (!testcases.length) throw new HttpError(400, 'Không có testcase nào để chạy');
    const release = acquireJob();

    const runId = newId('r_');
    const runRef = projectRef(teamId, projectId).collection('runs').doc(runId);
    const totals = { total: testcases.length, passed: 0, failed: 0, blocked: 0, done: 0 };
    await runRef.set({
      projectId,
      status: 'running',
      startedAt: Date.now(),
      finishedAt: null,
      startedBy: { uid: req.user.uid, name: req.user.name },
      totals,
      url: project.url,
      model: engine === 'noai' ? 'playwright (không AI)' : `${llm.provider}/${llm.model}`,
      suite: { checklist: project.checklist || [], testcases },
      current: null,
      login: null,
      error: null,
    });

    // Stream newline-delimited JSON so the request (and CPU allocation) stays alive.
    res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('cache-control', 'no-cache');
    res.setHeader('x-accel-buffering', 'no');
    res.flushHeaders();
    const emit = (obj) => {
      try {
        res.write(JSON.stringify(obj) + '\n');
      } catch {}
    };
    emit({ type: 'started', runId });
    const heartbeat = setInterval(() => emit({ type: 'ping' }), 15000);

    const isCancelled = () => cancelled.has(runId);
    let browser;
    let shotCounter = 0;
    const saveShot = async (b64) => {
      if (!b64) return null;
      const shotId = `s${String(++shotCounter).padStart(4, '0')}`;
      await runRef.collection('shots').doc(shotId).set({ data: b64, createdAt: Date.now() });
      return shotId;
    };

    try {
      browser = await B.launchBrowser();
      activeRuns.set(runId, {
        closeBrowser: async () => {
          if (browser) await browser.close().catch(() => {});
        },
      });
      const secrets = await loadProjectSecrets(teamId, projectId, project);
      let storageState = null;

      if (project.login?.enabled && testcases.some((t) => t.requiresLogin)) {
        await runRef.update({ current: { id: '__login', title: 'Đăng nhập' } });
        const resRef = runRef.collection('results').doc('__login');
        const steps = [];
        await resRef.set({ tcId: '__login', title: 'Đăng nhập vào hệ thống', order: -1, status: 'running', steps, errors: [], startedAt: Date.now() });
        const ctx = await B.newContext(browser);
        const page = await ctx.newPage();
        const errors = B.collectErrors(page);
        const t0 = Date.now();
        let r;
        try {
          const loginHooks = {
            isCancelled,
            onStep: async (step, shot) => {
              step.shotId = await saveShot(shot);
              steps.push(step);
              await resRef.update({ steps });
              emit({ type: 'step', tcId: '__login', i: step.i });
            },
          };
          r = engine === 'noai'
            ? await performLoginNoAi({ page, login: project.login, secrets, errors, hooks: loginHooks })
            : await performLogin({ page, llm, login: project.login, secrets, useVision: llm.useVision, errors, hooks: loginHooks });
        } catch (e) {
          r = { status: 'blocked', actual: '', reason: String(e.message || e).slice(0, 500) };
        }
        await resRef.update({ status: r.status, actual: r.actual, reason: r.reason, errors: errors.slice(0, 30), durationMs: Date.now() - t0 });
        await runRef.update({ login: { status: r.status, reason: r.reason } });
        if (r.status === 'passed') storageState = await ctx.storageState();
        await ctx.close().catch(() => {});
      }

      const sessions = {
        guest: { ctx: null, page: null, errors: null },
        auth: { ctx: null, page: null, errors: null },
      };
      const getSession = async (needsLogin) => {
        const key = needsLogin && project.login?.enabled ? 'auth' : 'guest';
        const s = sessions[key];
        if (!s.ctx) {
          s.ctx = await B.newContext(browser, key === 'auth' ? storageState : null);
        }
        if (!s.page || s.page.isClosed()) {
          s.page = await s.ctx.newPage();
          s.errors = B.collectErrors(s.page);
          await s.page.goto(project.url, { waitUntil: 'domcontentloaded' }).catch((e) => s.errors.push({ type: 'nav', text: e.message.slice(0, 300) }));
          await B.settle(s.page);
        }
        return s;
      };

      let order = 0;
      try {
        for (const tc of testcases) {
          if (isCancelled()) break;
          order += 1;
          await runRef.update({ current: { id: tc.id, title: tc.title } });
          emit({ type: 'tc_start', tcId: tc.id });
          const resRef = runRef.collection('results').doc(tc.id.replace(/\//g, '_'));
          const steps = [];
          await resRef.set({ tcId: tc.id, title: tc.title, order, status: 'running', steps, errors: [], startedAt: Date.now() });
          const t0 = Date.now();
          let r;
          let tcErrors = [];
          try {
            if (tc.requiresLogin && project.login?.enabled && !storageState) {
              r = { status: 'blocked', actual: '', reason: 'Testcase cần đăng nhập nhưng bot không đăng nhập được' };
            } else {
              const s = await getSession(Boolean(tc.requiresLogin));
              s.errors.length = 0; // start fresh error log for this testcase while keeping live page/SPA state
              const tcHooks = {
                isCancelled,
                onStep: async (step, shot) => {
                  step.shotId = await saveShot(shot);
                  steps.push(step);
                  await resRef.update({ steps });
                  emit({ type: 'step', tcId: tc.id, i: step.i });
                },
              };
              r = engine === 'noai'
                ? await runNoAiTestcase({ page: s.page, tc, startUrl: project.url, secrets, errors: s.errors, hooks: tcHooks })
                : await runTestcase({ page: s.page, llm, tc, startUrl: project.url, secrets, useVision: llm.useVision, errors: s.errors, maxSteps: 18, hooks: tcHooks });
              tcErrors = s.errors.slice(0, 30);
            }
          } catch (e) {
            r = { status: 'blocked', actual: '', reason: 'Lỗi khi chạy: ' + String(e.message || e).slice(0, 500) };
          }
          totals[r.status] = (totals[r.status] || 0) + 1;
          totals.done += 1;
          await resRef.update({ status: r.status, actual: r.actual, reason: r.reason, errors: tcErrors, durationMs: Date.now() - t0 });
          await runRef.update({ totals });
          emit({ type: 'tc_done', tcId: tc.id, status: r.status });
        }
      } finally {
        if (sessions.guest.ctx) await sessions.guest.ctx.close().catch(() => {});
        if (sessions.auth.ctx) await sessions.auth.ctx.close().catch(() => {});
      }

      const status = isCancelled() ? 'cancelled' : 'completed';
      await runRef.update({ status, finishedAt: Date.now(), current: null, totals });
      await projectRef(teamId, projectId).update({
        lastRun: { id: runId, status, totals, at: Date.now() },
      });
      emit({ type: 'done', status, totals });
    } catch (e) {
      console.error('run failed', e);
      await runRef.update({ status: 'error', error: String(e.message || e).slice(0, 1000), finishedAt: Date.now(), current: null }).catch(() => {});
      emit({ type: 'error', message: String(e.message || e) });
    } finally {
      clearInterval(heartbeat);
      cancelled.delete(runId);
      activeRuns.delete(runId);
      release();
      if (browser) await browser.close().catch(() => {});
      res.end();
    }
  })
);

app.delete(
  '/api/teams/:teamId/projects/:projectId/runs/:runId',
  requireUser,
  wrap(async (req, res) => {
    await loadTeam(req);
    await db.recursiveDelete(projectRef(req.params.teamId, req.params.projectId).collection('runs').doc(req.params.runId));
    res.json({ ok: true });
  })
);

// ------------------------------------------------------------------ static + errors

const dist = path.join(__dirname, 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { maxAge: '1h', index: false }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: err.message || 'Lỗi máy chủ' });
});

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(PORT, HOST, () => console.log(`WebTest Bot listening on http://localhost:${PORT}`));

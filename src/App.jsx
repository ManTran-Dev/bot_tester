import React, { useState, useEffect, useRef } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, query, where, orderBy, onSnapshot } from 'firebase/firestore';
import { auth, db, signInWithGoogle, logOut, getStandaloneUrl, handleFirestoreError, OperationType } from './firebase';
import { api, streamRun } from './api';
import SuiteTab from './components/SuiteTab';
import RunsTab from './components/RunsTab';
import SettingsTab from './components/SettingsTab';
import ProjectModal from './components/ProjectModal';

export default function App() {
  const [user, setUser] = useState(undefined);
  const [authError, setAuthError] = useState('');
  const [showOpenBrowser, setShowOpenBrowser] = useState(false);

  const [teams, setTeams] = useState([]);
  const [teamId, setTeamId] = useState(null);
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState(null);

  const [tab, setTab] = useState('suite');
  const [projectModal, setProjectModal] = useState(null); // null | {} (new) | project (edit)
  const [toast, setToast] = useState(null);
  const [running, setRunning] = useState(false);
  const [activeRunId, setActiveRunId] = useState(null);
  const runAbortRef = useRef(null);

  const notify = (msg, isError = false) => {
    setToast({ msg, isError });
    window.clearTimeout(notify._t);
    notify._t = window.setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => {
    return onAuthStateChanged(auth, async (u) => {
      setUser(u || null);
      if (u) {
        try {
          await api('/api/me', { method: 'POST' });
        } catch (err) {
          console.error('init /api/me failed', err);
        }
      } else {
        setTeams([]);
        setTeamId(null);
        setProjects([]);
        setProjectId(null);
      }
    });
  }, []);

  useEffect(() => {
    if (!user) return;
    const q = query(collection(db, 'teams'), where('memberIds', 'array-contains', user.uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        setTeams(list);
        setTeamId((cur) => (cur && list.some((t) => t.id === cur) ? cur : list[0]?.id || null));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'teams')
    );
    return () => unsub();
  }, [user]);

  useEffect(() => {
    if (!user || !teamId) {
      setProjects([]);
      setProjectId(null);
      return;
    }
    const path = `teams/${teamId}/projects`;
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setProjects(list);
        setProjectId((cur) => (cur && list.some((p) => p.id === cur) ? cur : list[0]?.id || null));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, path)
    );
    return () => unsub();
  }, [user, teamId]);

  const team = teams.find((t) => t.id === teamId) || null;
  const project = projects.find((p) => p.id === projectId) || null;

  async function handleSignIn() {
    setAuthError('');
    setShowOpenBrowser(false);
    try {
      await signInWithGoogle();
    } catch (err) {
      const code = err?.code || '';
      if (
        ['auth/popup-blocked', 'auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/unauthorized-domain'].includes(code) ||
        window.self !== window.top
      ) {
        setShowOpenBrowser(true);
      }
      setAuthError(err?.message || 'Không đăng nhập được');
    }
  }

  async function handleCreateTeam() {
    const name = window.prompt('Tên nhóm mới:');
    if (!name?.trim()) return;
    try {
      const r = await api('/api/teams', { method: 'POST', body: { name: name.trim() } });
      setTeamId(r.teamId);
      notify('Đã tạo nhóm mới');
    } catch (err) {
      notify(err.message, true);
    }
  }

  async function handleSaveProject(payload) {
    if (projectModal?.id) {
      await api(`/api/teams/${team.id}/projects/${projectModal.id}`, { method: 'PUT', body: payload });
      notify('Đã cập nhật dự án');
    } else {
      const r = await api(`/api/teams/${team.id}/projects`, { method: 'POST', body: payload });
      setProjectId(r.projectId);
      setTab('suite');
      notify('Đã tạo dự án mới');
    }
  }

  async function handleDeleteProject(pid) {
    try {
      await api(`/api/teams/${team.id}/projects/${pid}`, { method: 'DELETE' });
      if (projectId === pid) setProjectId(null);
      notify('Đã xoá dự án');
    } catch (err) {
      notify(err.message, true);
    }
  }

  async function handleStartRun(testcaseIds, engine = 'noai') {
    if (!team || !project) return;
    if (engine === 'ai' && !team.llm?.model) {
      notify('Vui lòng cấu hình AI trong mục "Cài đặt AI" trước, hoặc chọn chạy Không AI.', true);
      setTab('settings');
      return;
    }
    setRunning(true);
    setTab('runs');
    const ctrl = new AbortController();
    runAbortRef.current = ctrl;
    try {
      await streamRun(
        `/api/teams/${team.id}/projects/${project.id}/runs`,
        { engine, ...(testcaseIds ? { testcaseIds } : {}) },
        (evt) => {
          if (evt.type === 'started') setActiveRunId(evt.runId);
          if (evt.type === 'done') {
            notify(
              `Hoàn tất: ${evt.totals?.passed || 0} đạt, ${evt.totals?.failed || 0} lỗi, ${evt.totals?.blocked || 0} bị chặn`
            );
          }
          if (evt.type === 'error') {
            notify(evt.message || 'Lỗi khi chạy kiểm thử', true);
          }
        },
        ctrl.signal
      );
    } catch (err) {
      if (err.name !== 'AbortError') notify(err.message, true);
    } finally {
      setRunning(false);
      runAbortRef.current = null;
    }
  }

  async function handleCancelRun(runId) {
    if (!team || !project) return;
    try {
      await api(`/api/teams/${team.id}/projects/${project.id}/runs/${runId}/cancel`, { method: 'POST' });
      runAbortRef.current?.abort();
      runAbortRef.current = null;
      setRunning(false);
      notify('Đã dừng lần chạy');
    } catch (err) {
      notify(err.message, true);
    }
  }

  if (user === undefined) {
    return (
      <div className="landing">
        <div className="spinner" style={{ width: 28, height: 28, color: 'var(--primary)' }} />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="landing">
        <div className="landing-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="brand-mark">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12l5 5L20 7" />
              </svg>
            </div>
            <strong>WebTest Bot</strong>
          </div>

          <h1>Bot kiểm thử website tự động bằng AI cho cả team</h1>
          <p className="lead">
            Gửi link và kịch bản kiểm thử. Bot quét trang web, đề xuất checklist và testcase để bạn
            chỉnh sửa, sau đó tự mở trình duyệt thực thi từng bước và lưu lại lịch sử cho nhóm.
          </p>

          <div className="landing-steps">
            <div className="landing-step">
              <strong>1. Link & Kịch bản</strong>
              <span>Hỗ trợ cả trang công khai và trang cần đăng nhập (mật khẩu giữ riêng phía máy chủ).</span>
            </div>
            <div className="landing-step">
              <strong>2. Sửa Checklist & Testcase</strong>
              <span>AI đề xuất bộ test. Chỉnh sửa trực tiếp trên bảng, xuất hoặc nhập Excel dễ dàng.</span>
            </div>
            <div className="landing-step">
              <strong>3. Bot chạy & Báo cáo</strong>
              <span>Tự chọn AI bạn muốn (Gemini, OpenAI, Claude, Ollama...). Lưu ảnh chụp từng bước và lịch sử.</span>
            </div>
          </div>

          {authError && <div className="alert alert-error">{authError}</div>}

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-lg" onClick={handleSignIn}>
              Đăng nhập bằng Google
            </button>
            {(showOpenBrowser || window.self !== window.top) && (
              <a
                className="btn btn-lg"
                href={getStandaloneUrl()}
                target="_blank"
                rel="noopener noreferrer"
              >
                Mở trong trình duyệt để đăng nhập
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12l5 5L20 7" />
            </svg>
          </div>
          <div>
            <div className="brand-title">WebTest Bot</div>
            <div className="brand-sub">AI QA cho team</div>
          </div>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-label">
            <span>Nhóm</span>
            <button className="btn btn-ghost btn-sm" style={{ padding: '2px 6px' }} onClick={handleCreateTeam}>
              + Mới
            </button>
          </div>
          <select
            className="team-select"
            value={teamId || ''}
            onChange={(e) => {
              setTeamId(e.target.value);
              setProjectId(null);
            }}
          >
            {teams.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </div>

        <div className="sidebar-section" style={{ paddingBottom: 0 }}>
          <div className="sidebar-label">
            <span>Dự án ({projects.length})</span>
            <button
              className="btn btn-ghost btn-sm"
              style={{ padding: '2px 6px' }}
              disabled={!team}
              onClick={() => setProjectModal({})}
            >
              + Thêm
            </button>
          </div>
        </div>

        <div className="project-list">
          {projects.map((p) => (
            <button
              key={p.id}
              className={`project-item ${p.id === projectId && tab !== 'settings' ? 'active' : ''}`}
              onClick={() => {
                setProjectId(p.id);
                if (tab === 'settings') setTab('suite');
              }}
            >
              <span className="project-item-name">{p.name}</span>
              <span className="project-item-url mono">{p.url}</span>
              <span className="project-item-meta">
                <span>{(p.testcases || []).length} TC</span>
                {p.lastRun?.totals && (
                  <>
                    <span>·</span>
                    <span style={{ color: p.lastRun.totals.failed > 0 ? 'var(--fail)' : 'var(--pass)' }}>
                      {p.lastRun.totals.passed}/{p.lastRun.totals.total} đạt
                    </span>
                  </>
                )}
              </span>
            </button>
          ))}
          {projects.length === 0 && (
            <div style={{ padding: '16px 8px', fontSize: 12.5, color: 'var(--text-subtle)', textAlign: 'center' }}>
              Chưa có dự án nào. Bấm <strong>+ Thêm</strong> để bắt đầu.
            </div>
          )}
        </div>

        <div className="sidebar-footer">
          <button
            className={`btn btn-sm ${tab === 'settings' ? 'btn-primary' : ''}`}
            style={{ width: '100%', justifyContent: 'flex-start' }}
            disabled={!team}
            onClick={() => setTab('settings')}
          >
            Cài đặt AI & Thành viên
          </button>
          <div className="user-row">
            {user.photoURL ? (
              <img src={user.photoURL} alt="" className="avatar" />
            ) : (
              <div className="avatar">{(user.displayName || user.email || '?')[0].toUpperCase()}</div>
            )}
            <div className="user-info">
              <div className="user-name">{user.displayName || user.email}</div>
              <div className="user-email">{user.email}</div>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={logOut} title="Đăng xuất">
              Thoát
            </button>
          </div>
        </div>
      </aside>

      <main className="main">
        {tab === 'settings' && team ? (
          <>
            <header className="topbar" style={{ paddingBottom: 16 }}>
              <div className="topbar-row">
                <div className="project-heading">
                  <h1>Cài đặt AI & Thành viên</h1>
                  <div className="project-sub">Nhóm: {team.name}</div>
                </div>
              </div>
            </header>
            <div className="content">
              <SettingsTab team={team} currentUser={user} onNotify={notify} />
            </div>
          </>
        ) : project && team ? (
          <>
            <header className="topbar">
              <div className="topbar-row">
                <div className="project-heading">
                  <h1>{project.name}</h1>
                  <div className="project-sub">
                    <a href={project.url} target="_blank" rel="noopener noreferrer" className="mono">
                      {project.url}
                    </a>
                    {project.login?.enabled && (
                      <span className="badge badge-teal">Có đăng nhập</span>
                    )}
                    {team.llm?.model ? (
                      <span className="badge badge-neutral mono">{team.llm.provider}/{team.llm.model}</span>
                    ) : (
                      <button
                        className="badge badge-blocked"
                        style={{ border: 'none', cursor: 'pointer' }}
                        onClick={() => setTab('settings')}
                      >
                        Chưa cấu hình AI
                      </button>
                    )}
                  </div>
                </div>

                <div className="topbar-actions">
                  <button className="btn btn-sm" onClick={() => setProjectModal(project)}>
                    Sửa dự án & Login
                  </button>
                </div>
              </div>

              <div className="tabs">
                <button
                  className={`tab-btn ${tab === 'suite' ? 'active' : ''}`}
                  onClick={() => setTab('suite')}
                >
                  Bộ kiểm thử
                  <span className="tab-count">{(project.testcases || []).length}</span>
                </button>
                <button
                  className={`tab-btn ${tab === 'runs' ? 'active' : ''}`}
                  onClick={() => setTab('runs')}
                >
                  Chạy & Lịch sử
                  {running && <span className="spinner" style={{ width: 11, height: 11 }} />}
                </button>
              </div>
            </header>

            <div className="content">
              {tab === 'suite' ? (
                <SuiteTab
                  team={team}
                  project={project}
                  onNotify={notify}
                  onStartRun={handleStartRun}
                />
              ) : (
                <RunsTab
                  team={team}
                  project={project}
                  activeRunId={activeRunId}
                  onSelectRun={setActiveRunId}
                  onStartRun={handleStartRun}
                  onCancelRun={handleCancelRun}
                  isRunning={running}
                  onNotify={notify}
                />
              )}
            </div>
          </>
        ) : (
          <div className="content" style={{ marginTop: 48 }}>
            <div className="panel">
              <div className="empty-state">
                <h3>Chào mừng đến với WebTest Bot</h3>
                <p>
                  Tạo dự án kiểm thử đầu tiên bằng cách nhập đường link website và kịch bản muốn
                  test. Sau đó cấu hình nhà cung cấp AI của nhóm trong mục Cài đặt AI.
                </p>
                <div className="toolbar-group" style={{ justifyContent: 'center' }}>
                  <button className="btn btn-primary" disabled={!team} onClick={() => setProjectModal({})}>
                    + Tạo dự án đầu tiên
                  </button>
                  <button className="btn" disabled={!team} onClick={() => setTab('settings')}>
                    Cấu hình AI
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {projectModal && (
        <ProjectModal
          project={projectModal}
          onClose={() => setProjectModal(null)}
          onSave={handleSaveProject}
          onDelete={handleDeleteProject}
        />
      )}

      {toast && (
        <div className={`toast ${toast.isError ? 'error' : ''}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  );
}

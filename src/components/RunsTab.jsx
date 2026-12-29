import React, { useState, useEffect } from 'react';
import { collection, query, orderBy, limit, onSnapshot, doc, getDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { api } from '../api';

function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function fmtDur(ms) {
  if (!ms) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function statusLabel(s) {
  switch (s) {
    case 'passed': return 'Đạt';
    case 'failed': return 'Lỗi';
    case 'blocked': return 'Bị chặn';
    case 'running': return 'Đang chạy';
    case 'completed': return 'Hoàn tất';
    case 'cancelled': return 'Đã huỷ';
    case 'error': return 'Sự cố';
    default: return s || '—';
  }
}

export default function RunsTab({ team, project, activeRunId, onSelectRun, onStartRun, onCancelRun, isRunning, onNotify }) {
  const [runs, setRuns] = useState([]);
  const [selectedId, setSelectedId] = useState(activeRunId || null);
  const [results, setResults] = useState([]);
  const [expanded, setExpanded] = useState({});
  const [shots, setShots] = useState({});
  const [lightbox, setLightbox] = useState(null);

  useEffect(() => {
    if (activeRunId) setSelectedId(activeRunId);
  }, [activeRunId]);

  useEffect(() => {
    const path = `teams/${team.id}/projects/${project.id}/runs`;
    const q = query(collection(db, path), orderBy('startedAt', 'desc'), limit(30));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setRuns(list);
        setSelectedId((cur) => {
          if (cur && list.some((r) => r.id === cur)) return cur;
          return list[0]?.id || null;
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, path)
    );
    return () => unsub();
  }, [team.id, project.id]);

  useEffect(() => {
    if (!selectedId) {
      setResults([]);
      return;
    }
    const path = `teams/${team.id}/projects/${project.id}/runs/${selectedId}/results`;
    const q = query(collection(db, path), orderBy('order', 'asc'));
    const unsub = onSnapshot(
      q,
      (snap) => setResults(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => handleFirestoreError(err, OperationType.LIST, path)
    );
    return () => unsub();
  }, [team.id, project.id, selectedId]);

  const selectedRun = runs.find((r) => r.id === selectedId) || null;

  async function loadShot(runId, shotId) {
    const key = `${runId}/${shotId}`;
    if (shots[key]) return;
    setShots((prev) => ({ ...prev, [key]: 'loading' }));
    try {
      const snap = await getDoc(
        doc(db, `teams/${team.id}/projects/${project.id}/runs/${runId}/shots/${shotId}`)
      );
      if (snap.exists()) {
        setShots((prev) => ({ ...prev, [key]: `data:image/jpeg;base64,${snap.data().data}` }));
      } else {
        setShots((prev) => ({ ...prev, [key]: 'missing' }));
      }
    } catch {
      setShots((prev) => ({ ...prev, [key]: 'missing' }));
    }
  }

  function toggleExpand(res) {
    setExpanded((prev) => {
      const next = { ...prev, [res.id]: !prev[res.id] };
      if (next[res.id] && selectedRun) {
        (res.steps || []).forEach((s) => {
          if (s.shotId) loadShot(selectedRun.id, s.shotId);
        });
      }
      return next;
    });
  }

  async function deleteRun(runId) {
    if (!window.confirm('Xoá lần chạy này khỏi lịch sử?')) return;
    try {
      await api(`/api/teams/${team.id}/projects/${project.id}/runs/${runId}`, { method: 'DELETE' });
      if (selectedId === runId) setSelectedId(null);
      onNotify('Đã xoá lịch sử chạy');
    } catch (err) {
      onNotify(err.message, true);
    }
  }

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-group">
          <button className="btn btn-primary" disabled={isRunning} onClick={() => onStartRun(null, 'noai')}>
            {isRunning ? <><span className="spinner" /> Bot đang chạy...</> : 'Chạy mới (Không AI)'}
          </button>
          <button className="btn" disabled={isRunning} onClick={() => onStartRun(null, 'ai')}>
            Chạy mới (AI)
          </button>
          {selectedRun?.status === 'running' && (
            <button className="btn btn-danger" onClick={() => onCancelRun(selectedRun.id)}>
              Dừng lần chạy
            </button>
          )}
        </div>
        <div className="toolbar-group">
          <span className="field-hint">{runs.length} lần chạy gần nhất</span>
        </div>
      </div>

      {runs.length === 0 ? (
        <div className="panel">
          <div className="empty-state">
            <h3>Chưa có lịch sử chạy nào</h3>
            <p>
              Hãy tạo hoặc kiểm tra bộ testcase ở tab <strong>Bộ kiểm thử</strong>, rồi bấm{' '}
              <strong>Chạy kiểm thử mới</strong> để bot tự động thao tác trên trình duyệt.
            </p>
          </div>
        </div>
      ) : (
        <div className="runs-layout">
          <div className="panel" style={{ overflow: 'hidden' }}>
            <div className="panel-head">
              <h2>Lịch sử chạy</h2>
            </div>
            <div>
              {runs.map((r) => (
                <button
                  key={r.id}
                  className={`run-item ${r.id === selectedId ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedId(r.id);
                    onSelectRun?.(r.id);
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span className={`badge badge-${r.status}`}>{statusLabel(r.status)}</span>
                    <span style={{ fontSize: 11.5, color: 'var(--text-subtle)' }}>
                      {r.totals?.done || 0}/{r.totals?.total || 0} TC
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{fmtTime(r.startedAt)}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {r.startedBy?.name || '—'} · <span className="mono">{r.model || ''}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, fontSize: 11.5, marginTop: 2 }}>
                    <span style={{ color: 'var(--pass)' }}>Đạt: {r.totals?.passed || 0}</span>
                    <span style={{ color: 'var(--fail)' }}>Lỗi: {r.totals?.failed || 0}</span>
                    <span style={{ color: 'var(--blocked)' }}>Chặn: {r.totals?.blocked || 0}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div>
            {selectedRun && (
              <>
                <div className="run-stats">
                  <div className="stat-card">
                    <div className="stat-label">Tổng testcase</div>
                    <div className="stat-value">
                      {selectedRun.totals?.done || 0}/{selectedRun.totals?.total || 0}
                    </div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-label" style={{ color: 'var(--pass)' }}>Đạt (Pass)</div>
                    <div className="stat-value" style={{ color: 'var(--pass)' }}>
                      {selectedRun.totals?.passed || 0}
                    </div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-label" style={{ color: 'var(--fail)' }}>Lỗi (Fail)</div>
                    <div className="stat-value" style={{ color: 'var(--fail)' }}>
                      {selectedRun.totals?.failed || 0}
                    </div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-label" style={{ color: 'var(--blocked)' }}>Bị chặn</div>
                    <div className="stat-value" style={{ color: 'var(--blocked)' }}>
                      {selectedRun.totals?.blocked || 0}
                    </div>
                  </div>
                </div>

                {selectedRun.status === 'running' && selectedRun.current && (
                  <div className="alert alert-info">
                    <span className="spinner" style={{ marginRight: 8 }} />
                    Đang chạy <strong>{selectedRun.current.id}</strong>: {selectedRun.current.title}
                  </div>
                )}

                {selectedRun.error && (
                  <div className="alert alert-error">Lỗi: {selectedRun.error}</div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                    URL: <span className="mono">{selectedRun.url}</span>
                    {selectedRun.finishedAt && ` · Thời gian: ${fmtDur(selectedRun.finishedAt - selectedRun.startedAt)}`}
                  </div>
                  {selectedRun.status !== 'running' && (
                    <button className="btn btn-sm btn-danger" onClick={() => deleteRun(selectedRun.id)}>
                      Xoá lần chạy
                    </button>
                  )}
                </div>

                {results.map((res) => {
                  const isOpen = Boolean(expanded[res.id]);
                  return (
                    <div className="tc-result-card" key={res.id}>
                      <button className="tc-result-head" onClick={() => toggleExpand(res)}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                          <span className={`badge badge-${res.status}`}>{statusLabel(res.status)}</span>
                          <span className="mono" style={{ fontWeight: 600 }}>{res.tcId}</span>
                          <span style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {res.title}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, fontSize: 12, color: 'var(--text-subtle)' }}>
                          <span>{(res.steps || []).length} bước</span>
                          {res.durationMs ? <span>{fmtDur(res.durationMs)}</span> : null}
                          <span>{isOpen ? '▾' : '▸'}</span>
                        </div>
                      </button>

                      {isOpen && (
                        <div className="tc-result-detail">
                          {res.actual && (
                            <p style={{ margin: '0 0 6px', fontSize: 13 }}>
                              <strong>Kết quả thực tế:</strong> {res.actual}
                            </p>
                          )}
                          {res.reason && (
                            <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-muted)' }}>
                              <strong>Nhận xét:</strong> {res.reason}
                            </p>
                          )}

                          {(res.steps || []).map((s, idx) => {
                            const key = `${selectedRun.id}/${s.shotId}`;
                            const imgSrc = s.shotId ? shots[key] : null;
                            return (
                              <div className="step-row" key={idx}>
                                <div className={`step-num ${s.ok ? 'ok' : 'err'}`}>{s.i || idx + 1}</div>
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontWeight: 600, fontSize: 13 }}>{s.description}</div>
                                  {s.thought && (
                                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                                      {s.thought}
                                    </div>
                                  )}
                                  {s.error && (
                                    <div style={{ fontSize: 12, color: 'var(--fail)', marginTop: 2 }}>
                                      Lỗi: {s.error}
                                    </div>
                                  )}
                                  {s.url && (
                                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-subtle)', marginTop: 3, wordBreak: 'break-all' }}>
                                      {s.url}
                                    </div>
                                  )}
                                </div>
                                {s.shotId && (
                                  imgSrc && imgSrc.startsWith('data:') ? (
                                    <img
                                      src={imgSrc}
                                      alt={`Bước ${s.i}`}
                                      className="step-thumb"
                                      onClick={() => setLightbox(imgSrc)}
                                    />
                                  ) : (
                                    <div
                                      className="step-thumb"
                                      style={{ display: 'grid', placeItems: 'center', fontSize: 11, color: 'var(--text-subtle)' }}
                                    >
                                      {imgSrc === 'loading' ? 'Đang tải...' : 'Không có ảnh'}
                                    </div>
                                  )
                                )}
                              </div>
                            );
                          })}

                          {(res.errors || []).length > 0 && (
                            <div className="error-list">
                              <strong>Lỗi console / mạng ({res.errors.length}):</strong>
                              {res.errors.map((e, i) => (
                                <div key={i} style={{ marginTop: 3 }}>
                                  [{e.type}] {e.text}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}

      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="Ảnh chụp màn hình" />
        </div>
      )}
    </div>
  );
}

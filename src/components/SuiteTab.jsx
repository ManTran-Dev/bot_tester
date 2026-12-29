import React, { useState, useRef, useEffect } from 'react';
import { api } from '../api';
import { exportSuiteToExcel, importSuiteFromExcel } from '../excel';

const PRIORITIES = ['Cao', 'Trung bình', 'Thấp'];

function nextId(list, prefix) {
  let max = 0;
  for (const item of list) {
    const m = String(item.id || '').match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${String(max + 1).padStart(2, '0')}`;
}

export default function SuiteTab({ team, project, onNotify, onStartRun }) {
  const [checklist, setChecklist] = useState(project.checklist || []);
  const [testcases, setTestcases] = useState(project.testcases || []);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [view, setView] = useState('testcases');
  const [genMode, setGenMode] = useState('replace');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState(new Set());
  const fileRef = useRef(null);

  // Sync from Firestore when user switches project or AI finishes updating (only if no unsaved edits).
  useEffect(() => {
    if (!dirty) {
      setChecklist(project.checklist || []);
      setTestcases(project.testcases || []);
    }
  }, [project.id, project.updatedAt, dirty]);

  useEffect(() => {
    setDirty(false);
    setSelectedIds(new Set());
    setChecklist(project.checklist || []);
    setTestcases(project.testcases || []);
  }, [project.id]);

  function updateChecklist(idx, patch) {
    setChecklist((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
    setDirty(true);
  }

  function addChecklist() {
    setChecklist((prev) => [
      ...prev,
      { id: nextId(prev, 'CL'), category: 'Chức năng', item: '', priority: 'Trung bình' },
    ]);
    setDirty(true);
  }

  function removeChecklist(idx) {
    setChecklist((prev) => prev.filter((_, i) => i !== idx));
    setDirty(true);
  }

  function updateTestcase(idx, patch) {
    setTestcases((prev) => prev.map((t, i) => (i === idx ? { ...t, ...patch } : t)));
    setDirty(true);
  }

  function addTestcase() {
    setTestcases((prev) => [
      ...prev,
      {
        id: nextId(prev, 'TC'),
        title: '',
        checklistIds: [],
        priority: 'Trung bình',
        requiresLogin: Boolean(project.login?.enabled),
        preconditions: '',
        testData: '',
        steps: [''],
        expected: '',
        enabled: true,
      },
    ]);
    setDirty(true);
  }

  function removeTestcase(idx) {
    const id = testcases[idx]?.id;
    setTestcases((prev) => prev.filter((_, i) => i !== idx));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setDirty(true);
  }

  async function saveSuite() {
    setSaving(true);
    try {
      await api(`/api/teams/${team.id}/projects/${project.id}/suite`, {
        method: 'PUT',
        body: { checklist, testcases },
      });
      setDirty(false);
      onNotify('Đã lưu bộ Checklist & Testcase');
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setSaving(false);
    }
  }

  async function handleGenerate(engine = 'noai') {
    if (engine === 'ai' && !team.llm?.model) {
      onNotify('Vui lòng cấu hình AI trong mục "Cài đặt AI" trước, hoặc dùng "Quét sinh test (Không AI)".', true);
      return;
    }
    if (genMode === 'replace' && (testcases.length || checklist.length)) {
      if (!window.confirm('Thao tác này sẽ tạo mới và thay thế toàn bộ Checklist & Testcase hiện tại. Tiếp tục?')) {
        return;
      }
    }
    setGenerating(true);
    try {
      const res = await api(`/api/teams/${team.id}/projects/${project.id}/generate`, {
        method: 'POST',
        body: { mode: genMode, engine },
      });
      setDirty(false);
      onNotify(`Đã sinh ${res.count.checklist} checklist và ${res.count.testcases} testcase (${engine === 'noai' ? 'Không AI' : 'AI'})`);
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setGenerating(false);
    }
  }

  async function handleImport(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = await importSuiteFromExcel(file);
      if (!parsed.checklist.length && !parsed.testcases.length) {
        onNotify('Không tìm thấy dữ liệu hợp lệ trong file Excel.', true);
        return;
      }
      if (parsed.checklist.length) setChecklist(parsed.checklist);
      if (parsed.testcases.length) setTestcases(parsed.testcases);
      setDirty(true);
      onNotify(`Đã nhập ${parsed.checklist.length} checklist, ${parsed.testcases.length} testcase. Nhớ bấm "Lưu".`);
    } catch (err) {
      onNotify('Lỗi đọc file Excel: ' + err.message, true);
    }
  }

  async function handleRunSelected(engine = 'noai') {
    if (dirty) {
      await saveSuite();
    }
    const ids = selectedIds.size > 0 ? Array.from(selectedIds) : null;
    onStartRun(ids, engine);
  }

  function toggleSelect(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const q = search.trim().toLowerCase();
  const filteredTc = testcases
    .map((t, idx) => ({ t, idx }))
    .filter(
      ({ t }) =>
        !q ||
        t.id.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        (t.expected || '').toLowerCase().includes(q)
    );
  const filteredCl = checklist
    .map((c, idx) => ({ c, idx }))
    .filter(
      ({ c }) =>
        !q ||
        c.id.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        c.item.toLowerCase().includes(q)
    );

  const enabledCount = testcases.filter((t) => t.enabled !== false).length;

  return (
    <div>
      {project.scenario && (
        <div className="scenario-box">
          <div className="scenario-box-title">Kịch bản kiểm thử</div>
          <div className="scenario-text">{project.scenario}</div>
        </div>
      )}

      <div className="toolbar">
        <div className="toolbar-group">
          <select
            className="select"
            style={{ width: 'auto', padding: '6px 10px' }}
            value={genMode}
            onChange={(e) => setGenMode(e.target.value)}
            disabled={generating}
          >
            <option value="replace">Sinh mới (thay thế)</option>
            <option value="append">Sinh bổ sung</option>
          </select>
          <button className="btn btn-primary" onClick={() => handleGenerate('noai')} disabled={generating}>
            {generating ? (
              <>
                <span className="spinner" /> Đang quét trang...
              </>
            ) : (
              'Quét sinh test (Không AI)'
            )}
          </button>
          <button
            className="btn"
            onClick={() => handleGenerate('ai')}
            disabled={generating}
            title="Dùng AI đã cấu hình để sinh từ kịch bản mô tả tự do"
          >
            AI sinh test
          </button>
          <button
            className="btn btn-primary"
            style={{ background: '#15803d', borderColor: '#15803d' }}
            disabled={generating || saving || (!testcases.length && !selectedIds.size)}
            onClick={() => handleRunSelected('noai')}
          >
            {selectedIds.size > 0
              ? `Chạy Không AI (${selectedIds.size})`
              : `Chạy Không AI (${enabledCount})`}
          </button>
          <button
            className="btn"
            disabled={generating || saving || (!testcases.length && !selectedIds.size)}
            onClick={() => handleRunSelected('ai')}
            title="Chạy bằng AI (tự hiểu các bước viết tự do)"
          >
            Chạy (AI)
          </button>
        </div>

        <div className="toolbar-group">
          {dirty && <span className="badge badge-blocked">Chưa lưu</span>}
          <button className="btn btn-primary" onClick={saveSuite} disabled={!dirty || saving}>
            {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
          </button>
          <button
            className="btn"
            onClick={() => exportSuiteToExcel(project.name, checklist, testcases)}
          >
            Xuất Excel
          </button>
          <button className="btn" onClick={() => fileRef.current?.click()}>
            Nhập Excel
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            style={{ display: 'none' }}
            onChange={handleImport}
          />
        </div>
      </div>

      {project.summary && (
        <div className="alert alert-info" style={{ fontSize: 12.5 }}>
          <strong>Tóm tắt quét trang:</strong> {project.summary}
        </div>
      )}

      <details className="scenario-box" style={{ padding: '9px 14px' }}>
        <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: 'var(--primary)' }}>
          Cú pháp các bước chạy Không AI (miễn phí 100%, không cần API key)
        </summary>
        <div className="mono" style={{ fontSize: 12, marginTop: 8, lineHeight: 1.7, color: 'var(--text-muted)' }}>
          <div><strong>goto:</strong> https://example.com &nbsp;·&nbsp; <strong>click:</strong> Đăng nhập &nbsp;·&nbsp; <strong>fill:</strong> Email = test@example.com &nbsp;(hỗ trợ <code>{'{{USERNAME}}'}</code>, <code>{'{{PASSWORD}}'}</code>)</div>
          <div><strong>select:</strong> Quốc gia = Việt Nam &nbsp;·&nbsp; <strong>press:</strong> Enter &nbsp;·&nbsp; <strong>wait:</strong> 1000 &nbsp;·&nbsp; <strong>scroll:</strong> down</div>
          <div><strong>assert_text:</strong> Thành công &nbsp;·&nbsp; <strong>assert_no_text:</strong> Lỗi &nbsp;·&nbsp; <strong>assert_url:</strong> /dashboard &nbsp;·&nbsp; <strong>assert_visible:</strong> input[type="password"]</div>
          <div><strong>assert_no_errors</strong> (không lỗi JS / HTTP 5xx) &nbsp;·&nbsp; <strong>assert_images</strong> (mọi ảnh hiển thị tải OK)</div>
        </div>
      </details>

      <div className="panel">
        <div className="panel-head">
          <div className="toolbar-group">
            <button
              className={`btn btn-sm ${view === 'testcases' ? 'btn-primary' : ''}`}
              onClick={() => setView('testcases')}
            >
              Testcases ({testcases.length})
            </button>
            <button
              className={`btn btn-sm ${view === 'checklist' ? 'btn-primary' : ''}`}
              onClick={() => setView('checklist')}
            >
              Checklist ({checklist.length})
            </button>
          </div>

          <div className="toolbar-group">
            <input
              className="input"
              style={{ width: 220, padding: '5px 10px' }}
              placeholder="Tìm kiếm..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              className="btn btn-sm"
              onClick={view === 'testcases' ? addTestcase : addChecklist}
            >
              + Thêm {view === 'testcases' ? 'testcase' : 'checklist'}
            </button>
          </div>
        </div>

        {view === 'testcases' ? (
          testcases.length === 0 ? (
            <div className="empty-state">
              <h3>Chưa có testcase nào</h3>
              <p>
                Bấm <strong>AI sinh Checklist + Testcase</strong> để bot tự mở trang{' '}
                <span className="mono">{project.url}</span>, phân tích cấu trúc và đề xuất bộ kiểm
                thử, hoặc tự thêm thủ công / nhập từ Excel.
              </p>
              <button className="btn btn-primary" onClick={() => handleGenerate('noai')} disabled={generating}>
                Quét sinh test (Không AI)
              </button>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 34 }}>
                      <input
                        type="checkbox"
                        checked={selectedIds.size > 0 && selectedIds.size === testcases.length}
                        onChange={(e) =>
                          setSelectedIds(
                            e.target.checked ? new Set(testcases.map((t) => t.id)) : new Set()
                          )
                        }
                        title="Chọn tất cả để chạy"
                      />
                    </th>
                    <th style={{ width: 82 }}>ID</th>
                    <th style={{ minWidth: 200 }}>Tiêu đề & Dữ liệu</th>
                    <th style={{ minWidth: 260 }}>Các bước thực hiện (mỗi dòng 1 bước)</th>
                    <th style={{ minWidth: 200 }}>Kết quả mong đợi</th>
                    <th style={{ width: 112 }}>Ưu tiên</th>
                    <th style={{ width: 96 }}>Tuỳ chọn</th>
                    <th style={{ width: 42 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTc.map(({ t, idx }) => (
                    <tr key={`${t.id}-${idx}`} className={t.enabled === false ? 'row-disabled' : ''}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(t.id)}
                          onChange={() => toggleSelect(t.id)}
                        />
                      </td>
                      <td>
                        <input
                          className="cell-input mono"
                          value={t.id}
                          onChange={(e) => updateTestcase(idx, { id: e.target.value })}
                        />
                        <input
                          className="cell-input mono"
                          style={{ fontSize: 11, color: 'var(--text-subtle)' }}
                          placeholder="CL-01..."
                          title="Checklist ID liên quan"
                          value={(t.checklistIds || []).join(', ')}
                          onChange={(e) =>
                            updateTestcase(idx, {
                              checklistIds: e.target.value
                                .split(/[,\s]+/)
                                .filter(Boolean),
                            })
                          }
                        />
                      </td>
                      <td>
                        <textarea
                          className="cell-textarea"
                          style={{ fontWeight: 500, minHeight: 42 }}
                          value={t.title}
                          placeholder="Tên testcase..."
                          onChange={(e) => updateTestcase(idx, { title: e.target.value })}
                        />
                        <input
                          className="cell-input"
                          style={{ fontSize: 12, color: 'var(--text-muted)' }}
                          value={t.testData || ''}
                          placeholder="Dữ liệu test (vd: {{USERNAME}})"
                          onChange={(e) => updateTestcase(idx, { testData: e.target.value })}
                        />
                      </td>
                      <td>
                        <textarea
                          className="cell-textarea"
                          style={{ minHeight: 74 }}
                          value={(t.steps || []).join('\n')}
                          placeholder="Nhập bước 1&#10;Nhập bước 2..."
                          onChange={(e) =>
                            updateTestcase(idx, { steps: e.target.value.split('\n') })
                          }
                        />
                      </td>
                      <td>
                        <textarea
                          className="cell-textarea"
                          style={{ minHeight: 74 }}
                          value={t.expected || ''}
                          placeholder="Kết quả mong đợi..."
                          onChange={(e) => updateTestcase(idx, { expected: e.target.value })}
                        />
                      </td>
                      <td>
                        <select
                          className="cell-select"
                          value={t.priority || 'Trung bình'}
                          onChange={(e) => updateTestcase(idx, { priority: e.target.value })}
                        >
                          {PRIORITIES.map((p) => (
                            <option key={p} value={p}>{p}</option>
                          ))}
                        </select>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        <label className="checkbox-row" style={{ marginBottom: 4 }}>
                          <input
                            type="checkbox"
                            checked={t.enabled !== false}
                            onChange={(e) => updateTestcase(idx, { enabled: e.target.checked })}
                          />
                          Bật
                        </label>
                        <label className="checkbox-row" title="Cần đăng nhập trước khi chạy">
                          <input
                            type="checkbox"
                            checked={Boolean(t.requiresLogin)}
                            onChange={(e) => updateTestcase(idx, { requiresLogin: e.target.checked })}
                          />
                          Login
                        </label>
                      </td>
                      <td>
                        <button
                          className="btn btn-ghost btn-sm"
                          title="Xoá testcase"
                          onClick={() => removeTestcase(idx)}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : checklist.length === 0 ? (
          <div className="empty-state">
            <h3>Chưa có checklist nào</h3>
            <p>Dùng nút AI sinh hoặc thêm hạng mục kiểm tra thủ công.</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 96 }}>ID</th>
                  <th style={{ width: 160 }}>Nhóm</th>
                  <th>Hạng mục kiểm tra</th>
                  <th style={{ width: 130 }}>Ưu tiên</th>
                  <th style={{ width: 42 }}></th>
                </tr>
              </thead>
              <tbody>
                {filteredCl.map(({ c, idx }) => (
                  <tr key={`${c.id}-${idx}`}>
                    <td>
                      <input
                        className="cell-input mono"
                        value={c.id}
                        onChange={(e) => updateChecklist(idx, { id: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        className="cell-input"
                        value={c.category}
                        onChange={(e) => updateChecklist(idx, { category: e.target.value })}
                      />
                    </td>
                    <td>
                      <textarea
                        className="cell-textarea"
                        style={{ minHeight: 40 }}
                        value={c.item}
                        onChange={(e) => updateChecklist(idx, { item: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        className="cell-select"
                        value={c.priority || 'Trung bình'}
                        onChange={(e) => updateChecklist(idx, { priority: e.target.value })}
                      >
                        {PRIORITIES.map((p) => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <button
                        className="btn btn-ghost btn-sm"
                        title="Xoá hạng mục"
                        onClick={() => removeChecklist(idx)}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

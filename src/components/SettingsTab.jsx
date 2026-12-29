import React, { useState } from 'react';
import { api } from '../api';

const PRESETS = [
  { label: 'Gemini', provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
  { label: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'Claude', provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-latest' },
  { label: 'OpenRouter', provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash' },
  { label: 'Groq', provider: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  { label: 'Ollama (tunnel)', provider: 'openai', baseUrl: 'https://your-ollama-host/v1', model: 'qwen2.5:14b' },
];

export default function SettingsTab({ team, currentUser, onNotify }) {
  const isOwner = team.ownerId === currentUser.uid;
  const [provider, setProvider] = useState(team.llm?.provider || 'openai');
  const [baseUrl, setBaseUrl] = useState(team.llm?.baseUrl || 'https://api.openai.com/v1');
  const [model, setModel] = useState(team.llm?.model || '');
  const [apiKey, setApiKey] = useState('');
  const [useVision, setUseVision] = useState(Boolean(team.llm?.useVision));
  const [savingLlm, setSavingLlm] = useState(false);
  const [testingLlm, setTestingLlm] = useState(false);
  const [testResult, setTestResult] = useState(null);

  const [teamName, setTeamName] = useState(team.name || '');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);

  const members = Object.entries(team.members || {}).map(([uid, m]) => ({ uid, ...m }));

  function applyPreset(p) {
    setProvider(p.provider);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setTestResult(null);
  }

  async function saveLlm(e) {
    e.preventDefault();
    setSavingLlm(true);
    setTestResult(null);
    try {
      await api(`/api/teams/${team.id}/llm`, {
        method: 'PUT',
        body: {
          provider,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          ...(apiKey ? { apiKey: apiKey.trim() } : {}),
          useVision,
        },
      });
      setApiKey('');
      onNotify('Đã lưu cấu hình AI cho nhóm');
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setSavingLlm(false);
    }
  }

  async function testLlm() {
    setTestingLlm(true);
    setTestResult(null);
    try {
      const r = await api(`/api/teams/${team.id}/llm/test`, { method: 'POST' });
      setTestResult({ ok: true, message: `Kết nối thành công (${r.ms} ms)` });
    } catch (err) {
      setTestResult({ ok: false, message: err.message });
    } finally {
      setTestingLlm(false);
    }
  }

  async function saveTeamName(e) {
    e.preventDefault();
    try {
      await api(`/api/teams/${team.id}`, { method: 'PATCH', body: { name: teamName.trim() } });
      onNotify('Đã cập nhật tên nhóm');
    } catch (err) {
      onNotify(err.message, true);
    }
  }

  async function addInvite(e) {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setInviting(true);
    try {
      await api(`/api/teams/${team.id}/invites`, { method: 'POST', body: { email: inviteEmail.trim() } });
      setInviteEmail('');
      onNotify('Đã thêm email mời. Khi người đó đăng nhập bằng Google sẽ tự động vào nhóm.');
    } catch (err) {
      onNotify(err.message, true);
    } finally {
      setInviting(false);
    }
  }

  async function cancelInvite(email) {
    try {
      await api(`/api/teams/${team.id}/invites/${encodeURIComponent(email)}`, { method: 'DELETE' });
      onNotify('Đã huỷ lời mời');
    } catch (err) {
      onNotify(err.message, true);
    }
  }

  async function removeMember(uid, name) {
    if (!window.confirm(uid === currentUser.uid ? 'Rời khỏi nhóm này?' : `Xoá "${name}" khỏi nhóm?`)) return;
    try {
      await api(`/api/teams/${team.id}/members/${uid}`, { method: 'DELETE' });
      onNotify(uid === currentUser.uid ? 'Đã rời nhóm' : 'Đã xoá thành viên');
    } catch (err) {
      onNotify(err.message, true);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div className="panel">
        <div className="panel-head">
          <h2>Cấu hình AI (dùng được mọi nhà cung cấp)</h2>
          {team.llm?.model ? (
            <span className="badge badge-pass">Đang dùng: {team.llm.provider}/{team.llm.model}</span>
          ) : (
            <span className="badge badge-blocked">Chưa cấu hình</span>
          )}
        </div>
        <div className="panel-body">
          {!isOwner && (
            <div className="alert alert-info">
              Chỉ chủ nhóm mới chỉnh sửa được cấu hình AI. Bạn vẫn có thể kiểm tra kết nối.
            </div>
          )}

          {isOwner && (
            <div className="preset-row">
              {PRESETS.map((p) => (
                <button key={p.label} type="button" className="preset-chip" onClick={() => applyPreset(p)}>
                  {p.label}
                </button>
              ))}
            </div>
          )}

          <form onSubmit={saveLlm}>
            <div className="form-grid-2">
              <div className="field">
                <label>Chuẩn API</label>
                <select
                  className="select"
                  value={provider}
                  disabled={!isOwner}
                  onChange={(e) => setProvider(e.target.value)}
                >
                  <option value="openai">OpenAI-compatible (OpenAI, OpenRouter, Groq, DeepSeek, Ollama...)</option>
                  <option value="gemini">Google Gemini</option>
                  <option value="anthropic">Anthropic Claude</option>
                </select>
              </div>
              <div className="field">
                <label>Tên model *</label>
                <input
                  className="input mono"
                  value={model}
                  disabled={!isOwner}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="vd: gemini-2.5-flash, gpt-4o-mini..."
                  required
                />
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label>Base URL</label>
                <input
                  className="input mono"
                  value={baseUrl}
                  disabled={!isOwner}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                />
              </div>
              <div className="field">
                <label>
                  API Key{' '}
                  {team.llm?.hasKey && (
                    <span className="badge badge-pass" style={{ marginLeft: 4 }}>
                      Đã lưu ({team.llm.keyHint})
                    </span>
                  )}
                </label>
                <input
                  className="input mono"
                  type="password"
                  value={apiKey}
                  disabled={!isOwner}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={team.llm?.hasKey ? 'Để trống nếu giữ nguyên key cũ' : 'Dán API key (không bắt buộc nếu self-host)'}
                />
              </div>
            </div>

            <div className="field">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={useVision}
                  disabled={!isOwner}
                  onChange={(e) => setUseVision(e.target.checked)}
                />
                Gửi ảnh chụp màn hình cho AI khi chạy test (chính xác hơn nếu model hỗ trợ Vision, nhưng tốn token hơn)
              </label>
            </div>

            {testResult && (
              <div className={`alert ${testResult.ok ? 'alert-ok' : 'alert-error'}`}>
                {testResult.message}
              </div>
            )}

            <div className="toolbar-group">
              {isOwner && (
                <button type="submit" className="btn btn-primary" disabled={savingLlm}>
                  {savingLlm ? 'Đang lưu...' : 'Lưu cấu hình AI'}
                </button>
              )}
              <button
                type="button"
                className="btn"
                disabled={testingLlm || !team.llm?.model}
                onClick={testLlm}
              >
                {testingLlm ? <><span className="spinner" /> Đang thử...</> : 'Kiểm tra kết nối AI'}
              </button>
            </div>
          </form>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Nhóm & Thành viên</h2>
          <span className="badge badge-neutral">{members.length} thành viên</span>
        </div>
        <div className="panel-body">
          {isOwner && (
            <form onSubmit={saveTeamName} className="toolbar" style={{ marginBottom: 18 }}>
              <div className="toolbar-group" style={{ flex: 1 }}>
                <input
                  className="input"
                  style={{ maxWidth: 320 }}
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  placeholder="Tên nhóm"
                />
                <button type="submit" className="btn">Đổi tên nhóm</button>
              </div>
            </form>
          )}

          {isOwner && (
            <form onSubmit={addInvite} className="field" style={{ marginBottom: 18 }}>
              <label>Mời thành viên mới (theo email Google)</label>
              <div className="toolbar-group">
                <input
                  className="input"
                  style={{ maxWidth: 340 }}
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="dongnghiep@gmail.com"
                />
                <button type="submit" className="btn btn-primary" disabled={inviting}>
                  {inviting ? 'Đang mời...' : 'Mời vào nhóm'}
                </button>
              </div>
              <span className="field-hint">
                Người được mời chỉ cần mở đường link ứng dụng này và đăng nhập bằng đúng email Google là tự động vào nhóm.
              </span>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Thành viên</th>
                  <th>Email</th>
                  <th>Vai trò</th>
                  <th style={{ width: 90 }}></th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.uid}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {m.picture ? (
                          <img src={m.picture} alt="" className="avatar" />
                        ) : (
                          <div className="avatar">{(m.name || m.email || '?')[0].toUpperCase()}</div>
                        )}
                        <strong>{m.name || m.email}</strong>
                      </div>
                    </td>
                    <td className="mono">{m.email}</td>
                    <td>
                      <span className={`badge ${m.role === 'owner' ? 'badge-teal' : 'badge-neutral'}`}>
                        {m.role === 'owner' ? 'Chủ nhóm' : 'Thành viên'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {m.role !== 'owner' && (isOwner || m.uid === currentUser.uid) && (
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => removeMember(m.uid, m.name || m.email)}
                        >
                          {m.uid === currentUser.uid ? 'Rời' : 'Xoá'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {(team.inviteEmails || []).length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div className="sidebar-label" style={{ paddingLeft: 0 }}>Đang chờ tham gia</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {team.inviteEmails.map((em) => (
                  <span key={em} className="badge badge-blocked" style={{ padding: '4px 10px' }}>
                    {em}
                    {isOwner && (
                      <button
                        type="button"
                        onClick={() => cancelInvite(em)}
                        style={{ border: 'none', background: 'transparent', marginLeft: 6, color: 'inherit', padding: 0 }}
                        title="Huỷ lời mời"
                      >
                        ✕
                      </button>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

import React, { useState, useEffect } from 'react';

export default function ProjectModal({ project, onClose, onSave, onDelete }) {
  const isEdit = Boolean(project?.id);
  const [name, setName] = useState(project?.name || '');
  const [url, setUrl] = useState(project?.url || '');
  const [scenario, setScenario] = useState(project?.scenario || '');
  const [loginEnabled, setLoginEnabled] = useState(Boolean(project?.login?.enabled));
  const [loginUrl, setLoginUrl] = useState(project?.login?.loginUrl || '');
  const [username, setUsername] = useState(project?.login?.username || '');
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [hint, setHint] = useState(project?.login?.hint || '');
  const [successText, setSuccessText] = useState(project?.login?.successText || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        url: url.trim(),
        scenario: scenario.trim(),
        login: {
          enabled: loginEnabled,
          loginUrl: (loginUrl || url).trim(),
          username: username.trim(),
          ...(password ? { password } : {}),
          ...(clearPassword ? { clearPassword: true } : {}),
          hint: hint.trim(),
          successText: successText.trim(),
        },
      });
      onClose();
    } catch (err) {
      setError(err.message || 'Không lưu được dự án');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide" role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>{isEdit ? 'Chỉnh sửa dự án' : 'Tạo dự án kiểm thử mới'}</h2>
          <button className="btn btn-ghost" onClick={onClose} aria-label="Đóng">✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            {error && <div className="alert alert-error">{error}</div>}
            <div className="form-grid-2">
              <div className="field">
                <label>Tên dự án *</label>
                <input
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ví dụ: Trang quản trị đơn hàng"
                  required
                />
              </div>
              <div className="field">
                <label>URL trang cần kiểm thử *</label>
                <input
                  className="input mono"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com"
                  required
                />
              </div>
            </div>

            <div className="field">
              <label>Kịch bản kiểm thử</label>
              <textarea
                className="textarea"
                rows={4}
                value={scenario}
                onChange={(e) => setScenario(e.target.value)}
                placeholder="Mô tả các luồng muốn kiểm thử. Ví dụ: Đăng nhập bằng tài khoản đúng/sai, tìm kiếm sản phẩm, thêm vào giỏ hàng, kiểm tra validation form đặt hàng..."
              />
              <span className="field-hint">Càng mô tả cụ thể, AI càng sinh checklist và testcase sát nhu cầu.</span>
            </div>

            <div className="panel" style={{ marginTop: 12 }}>
              <div className="panel-head">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={loginEnabled}
                    onChange={(e) => setLoginEnabled(e.target.checked)}
                  />
                  Trang web cần đăng nhập
                </label>
                <span className="field-hint">Mật khẩu được lưu riêng trên máy chủ, không gửi cho AI</span>
              </div>
              {loginEnabled && (
                <div className="panel-body">
                  <div className="field">
                    <label>URL trang đăng nhập *</label>
                    <input
                      className="input mono"
                      type="url"
                      value={loginUrl}
                      onChange={(e) => setLoginUrl(e.target.value)}
                      placeholder={url || 'https://example.com/login'}
                      required={loginEnabled}
                    />
                  </div>
                  <div className="form-grid-2">
                    <div className="field">
                      <label>Tài khoản / Email</label>
                      <input
                        className="input"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="tester@example.com"
                      />
                    </div>
                    <div className="field">
                      <label>
                        Mật khẩu{' '}
                        {project?.login?.hasPassword && !clearPassword && (
                          <span className="badge badge-pass" style={{ marginLeft: 4 }}>Đã lưu</span>
                        )}
                      </label>
                      <input
                        className="input"
                        type="password"
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (e.target.value) setClearPassword(false);
                        }}
                        placeholder={project?.login?.hasPassword ? 'Để trống nếu giữ nguyên' : 'Nhập mật khẩu'}
                      />
                      {project?.login?.hasPassword && (
                        <label className="checkbox-row" style={{ fontSize: 12, marginTop: 2 }}>
                          <input
                            type="checkbox"
                            checked={clearPassword}
                            onChange={(e) => setClearPassword(e.target.checked)}
                          />
                          Xoá mật khẩu đã lưu
                        </label>
                      )}
                    </div>
                  </div>
                  <div className="form-grid-2">
                    <div className="field">
                      <label>Dấu hiệu đăng nhập thành công</label>
                      <input
                        className="input"
                        value={successText}
                        onChange={(e) => setSuccessText(e.target.value)}
                        placeholder="Ví dụ: Xin chào, Bảng điều khiển, Đăng xuất"
                      />
                    </div>
                    <div className="field">
                      <label>Hướng dẫn thêm cho bot</label>
                      <input
                        className="input"
                        value={hint}
                        onChange={(e) => setHint(e.target.value)}
                        placeholder="Ví dụ: Bấm nút Đăng nhập góc phải trước"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="modal-foot" style={{ justifyContent: isEdit ? 'space-between' : 'flex-end' }}>
            {isEdit && (
              <button
                type="button"
                className="btn btn-danger"
                onClick={async () => {
                  if (!window.confirm(`Xoá dự án "${project.name}" cùng toàn bộ lịch sử chạy?`)) return;
                  await onDelete(project.id);
                  onClose();
                }}
              >
                Xoá dự án
              </button>
            )}
            <div className="toolbar-group">
              <button type="button" className="btn" onClick={onClose}>Huỷ</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Đang lưu...' : isEdit ? 'Lưu thay đổi' : 'Tạo dự án'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

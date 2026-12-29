# WebTest Bot

Bot kiểm thử website tự động bằng AI cho team: nhập link & kịch bản → AI sinh checklist + testcase → sửa trực tiếp trên bảng (xuất/nhập Excel) → bot mở trình duyệt chạy từng bước bằng Playwright → lưu ảnh chụp, log lỗi console và lịch sử các lần chạy.

## Cấu trúc thư mục

- `server.js` — Backend Express + Firebase Admin SDK (xác thực token, quản lý team/mời thành viên, lưu secret riêng, gọi AI và stream tiến độ chạy test).
- `server/llm.js` — Client AI đa nhà cung cấp (OpenAI-compatible, Gemini, Anthropic Claude).
- `server/browser.js` — Playwright wrapper (chụp snapshot DOM, thực thi hành động, inject `{{USERNAME}}`/`{{PASSWORD}}` không gửi cho AI).
- `server/agent.js` — Prompt sinh Checklist/Testcase và vòng lặp AI điều khiển trình duyệt.
- `src/` — Frontend React + Vite:
  - `src/App.jsx` — Auth gate (Google Sign-In), sidebar nhóm/dự án, điều hướng tab.
  - `src/components/SuiteTab.jsx` — Bảng Checklist & Testcase sửa trực tiếp, AI sinh mới/bổ sung, xuất/nhập Excel.
  - `src/components/RunsTab.jsx` — Lịch sử các lần chạy, chi tiết từng bước + ảnh chụp màn hình + lỗi console/mạng.
  - `src/components/SettingsTab.jsx` — Cấu hình AI (preset Gemini, OpenAI, Claude, OpenRouter, Groq, Ollama…) & mời thành viên nhóm.
  - `src/components/ProjectModal.jsx` — Tạo/sửa dự án và cấu hình đăng nhập trang cần test.
  - `src/excel.js` — Xuất/nhập `.xlsx`.
  - `src/firebase.js` — Khởi tạo Firebase Web SDK (Auth + Firestore).
  - `src/api.js` — Helper gọi API kèm ID token và đọc stream NDJSON.
  - `src/styles.css` — Toàn bộ stylesheet.
- `firestore.rules` — Luật bảo mật Firestore (chỉ thành viên nhóm đọc được, toàn bộ ghi qua backend, khóa `teamSecrets`).
- `firebase-blueprint.json` — Mô tả schema dữ liệu Firestore.
- `scripts/bundle-chrome-libs.sh` — Script đóng gói thư viện `.so` (bao gồm `libsqlite3.so.0` cho HTTPS) và font để chạy Chromium trên Cloud Run base image tối giản.

## Chạy local

```bash
npm install
npm run browsers      # Cài Playwright Chromium headless shell
npm run build         # Build frontend vào dist/
npm start             # Chạy server tại http://localhost:8080
```

## Deploy lên Google Cloud Run (Starter Tier)

```bash
npm run bundle-libs   # Đóng gói shared libraries & fonts vào chrome-runtime/ (cần Docker)
npm run build
npm prune --omit=dev
CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy webtest-bot \
  --project=deep-authority-t3zd3 \
  --source . --no-build --base-image=nodejs22 --run-upload \
  --region=us-east1 --allow-unauthenticated --max=1 --no-cpu-boost \
  --set-env-vars=PLAYWRIGHT_BROWSERS_PATH=0 \
  --labels=managed-by=antigravity --quiet
```

## Lưu ý bảo mật

- `firebase-applet-config.json` chỉ chứa cấu hình public phía client của Firebase.
- API key của AI và mật khẩu trang cần test được lưu trong collection `teamSecrets` trên Firestore (bị khóa hoàn toàn khỏi client bởi `firestore.rules`).
- Rà soát lại `firestore.rules` trước khi mở rộng sử dụng.

import * as XLSX from 'xlsx';

export function exportSuiteToExcel(projectName, checklist = [], testcases = []) {
  const wb = XLSX.utils.book_new();

  const clRows = checklist.map((c) => ({
    ID: c.id || '',
    'Nhóm': c.category || '',
    'Hạng mục kiểm tra': c.item || '',
    'Độ ưu tiên': c.priority || 'Trung bình',
  }));
  const wsCl = XLSX.utils.json_to_sheet(
    clRows.length ? clRows : [{ ID: '', 'Nhóm': '', 'Hạng mục kiểm tra': '', 'Độ ưu tiên': '' }]
  );
  wsCl['!cols'] = [{ wch: 10 }, { wch: 18 }, { wch: 60 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, wsCl, 'Checklist');

  const tcRows = testcases.map((t) => ({
    ID: t.id || '',
    'Tiêu đề': t.title || '',
    'Checklist liên quan': (t.checklistIds || []).join(', '),
    'Độ ưu tiên': t.priority || 'Trung bình',
    'Cần đăng nhập': t.requiresLogin ? 'Có' : 'Không',
    'Bật chạy': t.enabled !== false ? 'Có' : 'Không',
    'Điều kiện tiên quyết': t.preconditions || '',
    'Dữ liệu kiểm thử': t.testData || '',
    'Các bước thực hiện': (t.steps || []).join('\n'),
    'Kết quả mong đợi': t.expected || '',
  }));
  const wsTc = XLSX.utils.json_to_sheet(
    tcRows.length
      ? tcRows
      : [
          {
            ID: '',
            'Tiêu đề': '',
            'Checklist liên quan': '',
            'Độ ưu tiên': '',
            'Cần đăng nhập': '',
            'Bật chạy': '',
            'Điều kiện tiên quyết': '',
            'Dữ liệu kiểm thử': '',
            'Các bước thực hiện': '',
            'Kết quả mong đợi': '',
          },
        ]
  );
  wsTc['!cols'] = [
    { wch: 10 },
    { wch: 36 },
    { wch: 18 },
    { wch: 12 },
    { wch: 14 },
    { wch: 10 },
    { wch: 24 },
    { wch: 22 },
    { wch: 48 },
    { wch: 38 },
  ];
  XLSX.utils.book_append_sheet(wb, wsTc, 'Testcases');

  const safeName = (projectName || 'webtest-suite').replace(/[^\p{L}\p{N}_-]+/gu, '_');
  XLSX.writeFile(wb, `${safeName}_suite.xlsx`);
}

function truthyVi(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return ['có', 'co', 'yes', 'true', '1', 'x'].includes(s);
}

export async function importSuiteFromExcel(file) {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });

  let checklist = [];
  const clSheetName = wb.SheetNames.find((n) => n.toLowerCase().includes('check'));
  if (clSheetName) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[clSheetName], { defval: '' });
    checklist = rows
      .map((r, i) => ({
        id: String(r.ID || r.id || `CL-${String(i + 1).padStart(2, '0')}`).trim(),
        category: String(r['Nhóm'] || r.category || 'Chức năng').trim(),
        item: String(r['Hạng mục kiểm tra'] || r.item || '').trim(),
        priority: String(r['Độ ưu tiên'] || r.priority || 'Trung bình').trim(),
      }))
      .filter((c) => c.item);
  }

  let testcases = [];
  const tcSheetName =
    wb.SheetNames.find((n) => n.toLowerCase().includes('test')) || wb.SheetNames[0];
  if (tcSheetName && tcSheetName !== clSheetName) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[tcSheetName], { defval: '' });
    testcases = rows
      .map((r, i) => {
        const stepsRaw = String(r['Các bước thực hiện'] || r.steps || '');
        const steps = stepsRaw
          .split(/\r?\n/)
          .map((s) => s.replace(/^\s*\d+[.)]\s*/, '').trim())
          .filter(Boolean);
        const enabledRaw = r['Bật chạy'] ?? r.enabled;
        const enabled = enabledRaw === '' || enabledRaw === undefined ? true : truthyVi(enabledRaw);
        return {
          id: String(r.ID || r.id || `TC-${String(i + 1).padStart(2, '0')}`).trim(),
          title: String(r['Tiêu đề'] || r.title || '').trim(),
          checklistIds: String(r['Checklist liên quan'] || r.checklistIds || '')
            .split(/[,\s]+/)
            .map((x) => x.trim())
            .filter(Boolean),
          priority: String(r['Độ ưu tiên'] || r.priority || 'Trung bình').trim(),
          requiresLogin: truthyVi(r['Cần đăng nhập'] ?? r.requiresLogin),
          enabled,
          preconditions: String(r['Điều kiện tiên quyết'] || r.preconditions || '').trim(),
          testData: String(r['Dữ liệu kiểm thử'] || r.testData || '').trim(),
          steps,
          expected: String(r['Kết quả mong đợi'] || r.expected || '').trim(),
        };
      })
      .filter((t) => t.title);
  }

  return { checklist, testcases };
}

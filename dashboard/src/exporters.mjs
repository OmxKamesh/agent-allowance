import { xlm } from './policy.mjs';

const rows = (state, nameOf) => state.events.slice().reverse().map((e) => ({
  Time: new Date(e.ts * 1000).toLocaleString('en-IN'),
  Event: e.type,
  Merchant: nameOf(e.merchant),
  'Amount (XLM)': xlm(e.amount ?? 0n),
  Note: e.reason ? e.reason : e.memo ?? '',
  Transaction: e.tx ?? '',
}));

export async function exportExcel(state, nameOf) {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows(state, nameOf)), 'Activity');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    { Setting: 'Balance (XLM)', Value: xlm(state.balance) },
    { Setting: 'Daily budget (XLM)', Value: xlm(state.policy.daily_limit) },
    { Setting: 'Per-call cap (XLM)', Value: xlm(state.policy.per_call_cap) },
    { Setting: 'Needs approval above (XLM)', Value: xlm(state.policy.approval_threshold) },
    { Setting: 'Paused', Value: state.paused ? 'Yes' : 'No' },
  ]), 'Policy');
  XLSX.writeFile(wb, 'agent-allowance-activity.xlsx');
}

export async function exportPdf(state, nameOf) {
  const { jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const doc = new jsPDF({ orientation: 'landscape' });
  doc.setFontSize(16);
  doc.text('Agent Allowance: activity report', 14, 16);
  doc.setFontSize(10);
  doc.text(`Balance ${xlm(state.balance)} XLM · daily budget ${xlm(state.policy.daily_limit)} XLM · cap ${xlm(state.policy.per_call_cap)} XLM · approval above ${xlm(state.policy.approval_threshold)} XLM`, 14, 23);
  const data = rows(state, nameOf);
  autoTable(doc, { startY: 28, head: [Object.keys(data[0] ?? { Time: '' })], body: data.map((r) => Object.values(r).map(String)), styles: { fontSize: 8 } });
  doc.save('agent-allowance-activity.pdf');
}

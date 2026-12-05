// Spreadsheet-safe CSV. Every field is quoted (quotes doubled), and a field that starts with
// = + - @ a tab or a carriage return gets a leading ' so Excel, Numbers and Sheets show it as text
// instead of running it as a formula (CSV injection).
export function csvField(v) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function csvRows(header, rows) {
  return [header.map(csvField).join(","), ...rows.map((r) => r.map(csvField).join(","))].join("\n");
}

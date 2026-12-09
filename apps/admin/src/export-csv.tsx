"use client";

/**
 * 把当前列表导出成 CSV。
 *
 * 控制面没有「导出」接口（导出会把租户账号清单带出控制面），所以这里在浏览器里
 * 把页面上已经显示的行写成 CSV，只导出用户已经看到的数据，不额外请求接口。
 */
export function ExportCsvButton({
  filename,
  columns,
  rows,
  label = "导出",
  disabled = false,
}: {
  filename: string;
  columns: string[];
  rows: (string | number)[][];
  label?: string;
  disabled?: boolean;
}) {
  const cell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;

  const download = () => {
    const csv = [columns.map(cell).join(","), ...rows.map((row) => row.map(cell).join(","))].join(
      "\n",
    );
    // BOM：让 Excel 正确识别 UTF-8 中文。
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <button type="button" className="btn secondary" onClick={download} disabled={disabled}>
      {label}
    </button>
  );
}

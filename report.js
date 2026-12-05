/* kawapato_conv 報告書（Excel）
 * analyze.js の結果（results）と issues から、ExcelJS でブックを組み立てる。 */
(function (g) {
  "use strict";

  const CFG = g.KAWAPATO_CONFIG || (typeof require !== "undefined" ? require("./config.js") : null);

  const FONT = "Arial";
  const HEAD_FILL = "FF1F4E78";
  const SUM_FILL = "FFF2F2F2";
  const CRIT_FILL = "FFF8CBAD";
  const ERR_FILL = "FFFFC7CE";
  const WARN_FILL = "FFFFF2CC";

  function f(opts) { return Object.assign({ name: FONT, size: 10 }, opts || {}); }
  function fill(argb) { return { type: "pattern", pattern: "solid", fgColor: { argb } }; }
  const THIN = { style: "thin", color: { argb: "FFBFBFBF" } };
  const BORDER = { top: THIN, left: THIN, bottom: THIN, right: THIN };

  function headRow(ws, rowNo, labels) {
    const row = ws.getRow(rowNo);
    labels.forEach((t, i) => {
      const c = row.getCell(i + 1);
      c.value = t;
      c.font = f({ bold: true, color: { argb: "FFFFFFFF" } });
      c.fill = fill(HEAD_FILL);
      c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      c.border = BORDER;
    });
    row.height = 30;
  }

  function styleBody(row, n, numFmtByCol) {
    for (let i = 1; i <= n; i++) {
      const c = row.getCell(i);
      c.font = c.font && c.font.bold ? c.font : f();
      c.border = BORDER;
      c.alignment = Object.assign({ vertical: "top" }, c.alignment || {});
      if (numFmtByCol && numFmtByCol[i]) c.numFmt = numFmtByCol[i];
    }
  }

  function levelText(i) { return i.level; }
  function critText(i) { return i.severity === "critical" ? "重大" : ""; }
  function courseText(i) { return i.course || ""; }
  function seasonText(i) { return i.season ? CFG.seasonJa[i.season] : "-"; }

  function linesSrc(i) {
    if (i.kind === "線の空き") return i.lines.map((l) => l.src).join("→");
    return i.lines.map((l) => l.src).join(", ");
  }
  function linesName(i) {
    if (i.kind === "線の空き") return i.lines.map((l) => l.name).join("→");
    if (i.facilityName) return i.facilityName;
    return i.lines.map((l) => l.name).join(", ");
  }

  // 内部の種類名 → 報告書に出す種類名
  const KIND_LABEL = {
    "線の空き": "線の空き",
    "事務所の空き": "事務所との空き",
    "事務所なし": "事務所なし",
    "行き止まり(戻りなし)": "行き止まり（戻りなし）",
    "分かれ道(要確認)": "分かれ道",
    "色(判別不能)": "色（判別不能）",
    "色(吸収できない)": "色（基準色から遠い）",
    "色(揺れ)": "色（揺れ）",
    "除外(座標が空)": "除外（座標が空）",
    "除外(ゴミ線)": "除外（幅の指定なし）",
    "太さ": "太さ",
    "夏の緑": "夏の緑",
    "緑と走行線の重なり": "緑と走行線の重なり",
    "線名の重複": "線名の重複",
    "橋・樋門の同名": "橋・樋門の同名"
  };

  // ---- ブックの組み立て ----
  // ExcelJS: ExcelJS ライブラリ本体、results: { key: analyzeCourse の結果 }、issues: 並べ替え済み
  function buildWorkbook(ExcelJS, results, issues, opt) {
    opt = opt || {};
    const wb = new ExcelJS.Workbook();
    wb.creator = "kawapato_conv";
    wb.created = new Date();

    const keys = [];
    CFG.courseOrder.forEach((c) => CFG.seasonOrder.forEach((s) => { if (results[`${c}_${s}`]) keys.push(`${c}_${s}`); }));

    const wsSum = wb.addWorksheet("サマリ");
    const wsStd = wb.addWorksheet("基準色");
    const wsIss = wb.addWorksheet("要確認一覧");
    const wsDst = wb.addWorksheet("距離");

    // ===== 要確認一覧 =====
    wsIss.getCell("A1").value = "要確認一覧（error・warning）";
    wsIss.getCell("A1").font = f({ bold: true, size: 14 });
    wsIss.getCell("A2").value = "重大 → error → warning の順に並べています。「探す場所」は、Google Earth Proの検索窓にそのまま貼り付けられる形式（緯度, 経度）です。線名はKMLの名前、通し番号はKML内の順（夏・冬フォルダごと）です。";
    wsIss.getCell("A2").font = f({ color: { argb: "FF595959" } });
    const IH = ["No.", "レベル", "重大", "コース", "季節", "種類", "線(通し番号)", "線名", "内容", "距離(m)", "探す場所(緯度, 経度)", "アプリの対処"];
    headRow(wsIss, 4, IH);
    issues.forEach((it, idx) => {
      const r = wsIss.getRow(5 + idx);
      const vals = [idx + 1, levelText(it), critText(it), courseText(it), seasonText(it), KIND_LABEL[it.kind] || it.kind,
        linesSrc(it), linesName(it), it.message, it.distance_m == null ? "" : it.distance_m, it.location || "", it.action || ""];
      vals.forEach((v, i) => { r.getCell(i + 1).value = v; });
      styleBody(r, IH.length, { 10: "#,##0" });
      r.getCell(9).alignment = { vertical: "top", wrapText: true };
      r.getCell(7).alignment = { vertical: "top", wrapText: true };
      r.getCell(8).alignment = { vertical: "top", wrapText: true };
      const color = it.severity === "critical" ? CRIT_FILL : (it.level === "error" ? ERR_FILL : WARN_FILL);
      if (it.severity === "critical" || it.level === "error") {
        for (let i = 1; i <= IH.length; i++) r.getCell(i).fill = fill(color);
      }
    });
    [6, 9, 6, 8, 6, 24, 18, 18, 70, 10, 26, 18].forEach((w, i) => { wsIss.getColumn(i + 1).width = w; });
    wsIss.views = [{ state: "frozen", ySplit: 4 }];
    const lastIss = 4 + Math.max(issues.length, 1);
    wsIss.autoFilter = { from: { row: 4, column: 1 }, to: { row: lastIss, column: IH.length } };

    // ===== 基準色 =====
    wsStd.getCell("A1").value = "基準色の表";
    wsStd.getCell("A1").font = f({ bold: true, size: 14 });
    headRow(wsStd, 3, ["区分", "区間の種類", "速度", "色名", "色コード", "太さ", "見本"]);
    CFG.classes.forEach((c, i) => {
      const r = wsStd.getRow(4 + i);
      const speedTxt = c.id === 4 ? "40km/h（B夏のみ50km/h）" : `${c.speed}km/h`;
      [c.mark, c.kind, speedTxt, c.colorName, c.color, c.width, ""].forEach((v, k) => { r.getCell(k + 1).value = v; });
      styleBody(r, 7);
      r.getCell(7).fill = fill("FF" + c.color.replace("#", "").toUpperCase());
    });
    wsStd.getCell("A10").value = "※ Google Earth Proで線の色を選ぶときは、色コード（16進）で指定してください。PDFの凡例の色は印刷用で、色コードとは見え方が少し異なります。";
    wsStd.getCell("A11").value = "※ ⑤（緑）は橋の上を端から端まで歩いて行う点検で、冬のコースのみです。時間・距離・ルートの流れに含めます。";
    wsStd.getCell("A10").font = f(); wsStd.getCell("A11").font = f();
    [8, 16, 24, 8, 12, 8, 10].forEach((w, i) => { wsStd.getColumn(i + 1).width = w; });

    // ===== 距離 =====
    wsDst.getCell("A1").value = "距離と所要時間（公式との比較）";
    wsDst.getCell("A1").font = f({ bold: true, size: 14 });
    const DH = ["コース", "季節",
      "出力①(km)", "出力②(km)", "出力③(km)", "出力④(km)", "出力⑤(km)", "出力合計(km)",
      "公式①(km)", "公式②(km)", "公式③(km)", "公式④(km)", "公式⑤(km)", "公式合計(km)",
      "差(km)", "差(%)", "走行時間・計算(h)", "公式所要時間(h)", "公式 燃料費対象時間(h)", "備考"];
    headRow(wsDst, 3, DH);
    wsDst.getRow(3).height = 42;
    keys.forEach((k, idx) => {
      const res = results[k];
      const m = res.meta;
      const off = CFG.official[k];
      const rn = 4 + idx;
      const r = wsDst.getRow(rn);
      const o = [1, 2, 3, 4, 5].map((i) => Math.round(m.km_by_class[i] * 100) / 100);
      r.getCell(1).value = res.course;
      r.getCell(2).value = CFG.seasonJa[res.season];
      o.forEach((v, i) => { r.getCell(3 + i).value = v; });
      r.getCell(8).value = { formula: `SUM(C${rn}:G${rn})`, result: o.reduce((a, b) => a + b, 0) };
      off.km.forEach((v, i) => { r.getCell(9 + i).value = v; r.getCell(9 + i).font = f({ color: { argb: "FF0000FF" } }); });
      const offTot = off.km.reduce((a, b) => a + b, 0);
      const outTot = o.reduce((a, b) => a + b, 0);
      r.getCell(14).value = { formula: `SUM(I${rn}:M${rn})`, result: offTot };
      r.getCell(15).value = { formula: `H${rn}-N${rn}`, result: outTot - offTot };
      r.getCell(16).value = { formula: `IF(N${rn}=0,0,O${rn}/N${rn})`, result: offTot === 0 ? 0 : (outTot - offTot) / offTot };
      r.getCell(17).value = Math.round(m.total_hours * 100) / 100;
      r.getCell(18).value = off.hours; r.getCell(18).font = f({ color: { argb: "FF0000FF" } });
      const fuel = off.hours - off.km[4] / CFG.classes[4].speed;
      r.getCell(19).value = { formula: `R${rn}-M${rn}/${CFG.classes[4].speed}`, result: fuel };
      r.getCell(20).value = off.reference || "";
      styleBody(r, DH.length, { 3: "0.00", 4: "0.00", 5: "0.00", 6: "0.00", 7: "0.00", 8: "0.00", 9: "0.00", 10: "0.00", 11: "0.00", 12: "0.00", 13: "0.00", 14: "0.00", 15: "0.00", 16: "0.0%", 17: "0.00", 18: "0.0", 19: "0.00" });
      r.getCell(20).alignment = { vertical: "top", wrapText: true };
    });
    const dn = 4 + keys.length;
    wsDst.getCell(`A${dn + 1}`).value = "※ 出力は、走行線（仮つなぎの区間は含まない）の長さの合計です。公式の数字（青字）は、PDFの距離表です。";
    wsDst.getCell(`A${dn + 2}`).value = "※ 公式の「燃料費対象時間」は、公式の所要時間から⑤（徒歩・2km/h）の時間を引いた値です。走行時間（計算）は、色別の距離を各速度で割った合計で、休憩時間は含みません。";
    wsDst.getCell(`A${dn + 1}`).font = f(); wsDst.getCell(`A${dn + 2}`).font = f();
    [8, 6, 11, 11, 11, 11, 11, 12, 11, 11, 11, 11, 11, 12, 10, 9, 14, 12, 16, 46].forEach((w, i) => { wsDst.getColumn(i + 1).width = w; });
    wsDst.views = [{ state: "frozen", xSplit: 2, ySplit: 3 }];

    // ===== サマリ =====
    wsSum.getCell("A1").value = "kawapato_conv 変換報告";
    wsSum.getCell("A1").font = f({ bold: true, size: 14 });
    wsSum.getCell("A2").value = `元データ：${opt.sourceName || ""}　作成日：${opt.dateText || ""}`;
    wsSum.getCell("A2").font = f({ color: { argb: "FF595959" } });
    wsSum.getCell("A4").value = "■ 件数";
    wsSum.getCell("A4").font = f({ bold: true, size: 11 });
    const SH = ["コース", "季節", "error", "warning", "うち重大", "info:走行線の数", "info:自動つなぎ(〜50m)", "info:向きを反転", "info:往復の寄り道(組)", "緑の線(本)", "除外した線(本)", "元の線の数", "照合"];
    headRow(wsSum, 5, SH);
    wsSum.getRow(5).height = 42;
    const cnt = (pred) => issues.filter(pred).length;
    let r0 = 6;
    keys.forEach((k, idx) => {
      const res = results[k], m = res.meta, c = m.counts;
      const rn = r0 + idx;
      const r = wsSum.getRow(rn);
      const E = cnt((i) => i.level === "error" && i.course === res.course && i.season === res.season);
      const W = cnt((i) => i.level === "warning" && i.course === res.course && i.season === res.season);
      const C = cnt((i) => i.severity === "critical" && i.course === res.course && i.season === res.season);
      r.getCell(1).value = res.course;
      r.getCell(2).value = CFG.seasonJa[res.season];
      const issRange = (col) => `'要確認一覧'!$${col}$5:$${col}$${lastIss}`;
      r.getCell(3).value = { formula: `COUNTIFS(${issRange("B")},"error",${issRange("D")},$A${rn},${issRange("E")},$B${rn})`, result: E };
      r.getCell(4).value = { formula: `COUNTIFS(${issRange("B")},"warning",${issRange("D")},$A${rn},${issRange("E")},$B${rn})`, result: W };
      r.getCell(5).value = { formula: `COUNTIFS(${issRange("C")},"重大",${issRange("D")},$A${rn},${issRange("E")},$B${rn})`, result: C };
      r.getCell(6).value = c.run_lines;
      r.getCell(7).value = c.auto_connected;
      r.getCell(8).value = c.reversed;
      r.getCell(9).value = c.detour_pairs;
      r.getCell(10).value = c.green_lines;
      r.getCell(11).value = c.excluded_lines;
      r.getCell(12).value = c.source_lines;
      r.getCell(13).value = { formula: `IF(F${rn}+J${rn}+K${rn}=L${rn},"一致","不一致")`, result: c.run_lines + c.green_lines + c.excluded_lines === c.source_lines ? "一致" : "不一致" };
      styleBody(r, SH.length);
    });
    const facRow = r0 + keys.length;
    {
      const r = wsSum.getRow(facRow);
      r.getCell(1).value = "橋・樋門（全コース共通）";
      r.getCell(2).value = "-";
      const issRange = (col) => `'要確認一覧'!$${col}$5:$${col}$${lastIss}`;
      const E = cnt((i) => i.level === "error" && !i.season);
      const W = cnt((i) => i.level === "warning" && !i.season);
      r.getCell(3).value = { formula: `COUNTIFS(${issRange("B")},"error",${issRange("E")},$B${facRow})`, result: E };
      r.getCell(4).value = { formula: `COUNTIFS(${issRange("B")},"warning",${issRange("E")},$B${facRow})`, result: W };
      r.getCell(5).value = { formula: `COUNTIFS(${issRange("C")},"重大",${issRange("E")},$B${facRow})`, result: 0 };
      styleBody(r, SH.length);
    }
    const totRow = facRow + 1;
    {
      const r = wsSum.getRow(totRow);
      r.getCell(1).value = "合計";
      const sumOf = (fn) => keys.reduce((a, k) => a + fn(results[k]), 0);
      const totals = {
        3: cnt((i) => i.level === "error"), 4: cnt((i) => i.level === "warning"), 5: cnt((i) => i.severity === "critical"),
        6: sumOf((x) => x.meta.counts.run_lines), 7: sumOf((x) => x.meta.counts.auto_connected), 8: sumOf((x) => x.meta.counts.reversed),
        9: sumOf((x) => x.meta.counts.detour_pairs), 10: sumOf((x) => x.meta.counts.green_lines), 11: sumOf((x) => x.meta.counts.excluded_lines),
        12: sumOf((x) => x.meta.counts.source_lines)
      };
      for (let col = 3; col <= 12; col++) {
        const L = String.fromCharCode(64 + col);
        r.getCell(col).value = { formula: `SUM(${L}${r0}:${L}${facRow})`, result: totals[col] };
      }
      styleBody(r, SH.length);
      for (let i = 1; i <= SH.length; i++) { r.getCell(i).font = f({ bold: true }); r.getCell(i).fill = fill(SUM_FILL); }
    }
    let n = totRow + 2;
    const notes = [
      "※ error・warning は「要確認一覧」から数えています。info は正常に処理した記録で、件数のみ掲載しています。",
      "※ 走行線（緑を除く）＋緑の線＋除外した線 ＝ 元の線の数 となることを、「照合」の列で確認しています。"
    ];
    notes.forEach((t) => { wsSum.getCell(`A${n}`).value = t; wsSum.getCell(`A${n}`).font = f(); n++; });
    n++;
    wsSum.getCell(`A${n}`).value = "■ 判定の基準";
    wsSum.getCell(`A${n}`).font = f({ bold: true, size: 11 });
    n++;
    const T = CFG.thresholds;
    const rules = [
      ["色の揺れ", `基準色との色相の差が±${T.hueTolerance}°以内 → 揺れとして吸収し、報告（warning）。超える場合は最寄りの区分に仮置きして要確認（warning）。判別できない色は error`],
      ["太さ", "基準の太さ（①〜④は5、⑤は10）から外れた線 → 基準に直して報告（warning）"],
      ["空き（自動でつなぐ）", `前の線の終点と次の線の始点が ${T.autoGapM}m 以内 → 自動でつなぐ（info）`],
      ["空き（要確認）", `${T.autoGapM}mを超え ${T.checkGapM}m まで → 直線でつなぎ、要確認（warning）`],
      ["空き（重大）", `${T.checkGapM}mを超える → 直線でつなぎ、重大（warning。一覧の先頭に表示）`],
      ["事務所", "起点・終点とも岩見沢河川事務所。空きの基準は線と同じ。事務所が見つからない場合は error"],
      ["往復の寄り道", `隣り合う2本の互いの点の${Math.round(T.detourRatio * 100)}%以上が${T.detourNearM}m以内で重なる → 往復として扱う（info）`],
      ["分かれ道", `${T.junctionM}m以内に${T.junctionMinEnds}本以上の端が集まり、往復で説明できない → 要確認（warning）。描いた順に進める`],
      ["除外する線", "幅の指定がない線、座標が空または2点未満の線 → ルートから除外して報告（warning）"],
      ["緑（⑤徒歩）", `冬のみ。時間・距離・ルートに含める。夏にある場合、走行線と${T.greenOverlapM}m以内で${Math.round(T.detourRatio * 100)}%以上重なる場合は報告（warning）`],
      ["名前の重複", "同じコース・季節内の線名の重複、橋・樋門の同名は報告のみ（warning）"]
    ];
    rules.forEach((rr) => {
      wsSum.getCell(`A${n}`).value = rr[0]; wsSum.getCell(`A${n}`).font = f({ bold: true });
      wsSum.getCell(`C${n}`).value = rr[1]; wsSum.getCell(`C${n}`).font = f();
      n++;
    });
    [22, 6, 9, 10, 10, 14, 18, 14, 18, 12, 14, 12, 8].forEach((w, i) => { wsSum.getColumn(i + 1).width = w; });

    return wb;
  }

  async function buildReportBuffer(ExcelJS, results, issues, opt) {
    const wb = buildWorkbook(ExcelJS, results, issues, opt);
    return wb.xlsx.writeBuffer();
  }

  const API = { buildWorkbook, buildReportBuffer };
  g.KawapatoReport = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);

const APP_INFO = {
  name: "kawapato-conv",
  version: "β0.5 (12/3)"
};

document.addEventListener("DOMContentLoaded", () => {
  // バージョン表示の反映
  const versionEl = document.getElementById("app-version");
  if (versionEl) {
    versionEl.textContent = APP_INFO.version;
  }

  const dropZone = document.getElementById("drop-zone");
  const fileInput = document.getElementById("file-input");
  const statusBar = document.getElementById("status-bar");
  const statusBadge = document.getElementById("status-badge");
  const resultSection = document.getElementById("result-section");
  const gpxList = document.getElementById("gpx-list");
  const geojsonList = document.getElementById("geojson-list");
  const warningCard = document.getElementById("warning-card");
  const unknownList = document.getElementById("unknown-list");
  const btnDownloadZip = document.getElementById("btn-download-zip");
  const btnDownloadReport = document.getElementById("btn-download-report");
  const summaryList = document.getElementById("summary-list");

  let generatedFiles = []; // { path, filename, content, type, meta, category }
  let lastAnalysis = null; // { sourceName, results, issues }

  // 画面全体でのブラウザ標準ドロップ（ダウンロード）動作を防止
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
  });

  // ドロップ枠・クリック選択の設定
  dropZone.addEventListener("click", () => {
    fileInput.value = "";
    fileInput.click();
  });

  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.add("dragover");
  });

  dropZone.addEventListener("dragleave", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove("dragover");
  });

  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFile(e.dataTransfer.files[0]);
    }
  });

  fileInput.addEventListener("change", (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFile(e.target.files[0]);
    }
  });

  // メイン処理：KMZ / KML 読み込み
  async function handleFile(file) {
    const ext = file.name.split(".").pop().toLowerCase();
    if (ext !== "kmz" && ext !== "kml") {
      showStatus("エラー：.kmz または .kml ファイルを選択してください。", true);
      updateBadge("形式エラー", "error");
      return;
    }

    showStatus(`「${file.name}」を解析中...`, false);
    updateBadge("解析中...", "working");

    try {
      let kmlText = "";
      if (ext === "kmz") {
        if (typeof JSZip === "undefined") {
          throw new Error("JSZipライブラリが読み込まれていません。ネット接続を確認してください。");
        }
        const zip = await JSZip.loadAsync(file);
        const kmlFile = Object.values(zip.files).find(
          (f) => !f.dir && f.name.toLowerCase().endsWith(".kml")
        );
        if (!kmlFile) {
          throw new Error("KMZ内にKMLファイルが見つかりませんでした。");
        }
        kmlText = await kmlFile.async("string");
      } else {
        kmlText = await file.text();
      }

      parseAndConvertKML(kmlText, file.name);
    } catch (err) {
      console.error(err);
      showStatus(`変換エラー：${err.message}`, true);
      updateBadge("変換エラー", "error");
    }
  }

  // KML内のStyleとStyleMapを解析して辞書化
  function extractLineStyles(xmlDoc) {
    const styles = new Map(); // styleId -> { stroke, strokeWidth, strokeOpacity }
    const styleMaps = new Map(); // styleMapId -> normalStyleId

    // 1. <Style id="..."> の解析
    xmlDoc.querySelectorAll("Style[id]").forEach((styleEl) => {
      const id = styleEl.getAttribute("id");
      const lineStyle = styleEl.querySelector("LineStyle");
      if (lineStyle) {
        const colorEl = lineStyle.querySelector("color");
        const widthEl = lineStyle.querySelector("width");
        const parsedColor = colorEl ? parseKmlColor(colorEl.textContent.trim()) : null;
        const width = widthEl ? parseFloat(widthEl.textContent.trim()) : null;

        styles.set(id, {
          stroke: parsedColor ? parsedColor.hex : null,
          strokeOpacity: parsedColor ? parsedColor.opacity : 1,
          strokeWidth: width !== null && !isNaN(width) && width > 0 ? width : null
        });
      }
    });

    // 2. <StyleMap id="..."> の解析（normalのstyleUrlを参照）
    xmlDoc.querySelectorAll("StyleMap[id]").forEach((smEl) => {
      const id = smEl.getAttribute("id");
      const pairs = smEl.querySelectorAll("Pair");
      let normalUrl = null;
      pairs.forEach((pair) => {
        const keyEl = pair.querySelector("key");
        const urlEl = pair.querySelector("styleUrl");
        if (keyEl && urlEl && keyEl.textContent.trim() === "normal") {
          normalUrl = urlEl.textContent.trim().replace(/^#/, "");
        }
      });
      if (normalUrl) {
        styleMaps.set(id, normalUrl);
      }
    });

    return { styles, styleMaps };
  }

  // KML色コード (aabbggrr) -> { hex: "#rrggbb", opacity: 0~1 }
  function parseKmlColor(kmlColor) {
    const clean = kmlColor.replace(/^#/, "").trim();
    if (clean.length === 8) {
      const aa = parseInt(clean.slice(0, 2), 16);
      const bb = clean.slice(2, 4);
      const gg = clean.slice(4, 6);
      const rr = clean.slice(6, 8);
      const opacity = Math.round((aa / 255) * 100) / 100;
      return {
        hex: `#${rr}${gg}${bb}`.toLowerCase(),
        opacity: isNaN(opacity) ? 1 : opacity
      };
    } else if (clean.length === 6) {
      const bb = clean.slice(0, 2);
      const gg = clean.slice(2, 4);
      const rr = clean.slice(4, 6);
      return {
        hex: `#${rr}${gg}${bb}`.toLowerCase(),
        opacity: 1
      };
    }
    return null;
  }

  // Placemarkに適用されるLineStyleを取得
  function resolveLineStyle(pm, styleDict) {
    // 幅の指定がない線は null のまま渡す（ゴミ線として除外するため）
    const defaultStyle = { stroke: null, strokeWidth: null, strokeOpacity: 1 };

    // インラインの <Style> がある場合
    const inlineLineStyle = pm.querySelector(":scope > Style > LineStyle");
    if (inlineLineStyle) {
      const colorEl = inlineLineStyle.querySelector("color");
      const widthEl = inlineLineStyle.querySelector("width");
      const parsedColor = colorEl ? parseKmlColor(colorEl.textContent.trim()) : null;
      const width = widthEl ? parseFloat(widthEl.textContent.trim()) : null;
      return {
        stroke: parsedColor ? parsedColor.hex : defaultStyle.stroke,
        strokeOpacity: parsedColor ? parsedColor.opacity : defaultStyle.strokeOpacity,
        strokeWidth: width !== null && !isNaN(width) && width > 0 ? width : defaultStyle.strokeWidth
      };
    }

    // <styleUrl> 参照がある場合
    const styleUrlEl = pm.querySelector(":scope > styleUrl");
    if (styleUrlEl) {
      let refId = styleUrlEl.textContent.trim().replace(/^#/, "");
      if (styleDict.styleMaps.has(refId)) {
        refId = styleDict.styleMaps.get(refId);
      }
      if (styleDict.styles.has(refId)) {
        return styleDict.styles.get(refId);
      }
    }

    return defaultStyle;
  }

  // KML解析とデータ振り分け
  function parseAndConvertKML(kmlText, sourceFilename) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(kmlText, "application/xml");
    const parseError = xmlDoc.querySelector("parsererror");
    if (parseError) {
      throw new Error("KMLのXML構造を解析できませんでした。");
    }

    const styleDict = extractLineStyles(xmlDoc);

    const bridgesGates = []; // 橋・樋門ポイント
    const officesMap = new Map(); // 事務所（重複排除用 Map）
    const coursesMap = new Map(); // コース別LineString
    const unknowns = []; // 削除された未分類ポイント
    const officeEntries = []; // 事務所（コース・季節ごとの確認用）
    const facilityItems = []; // 橋・樋門（同名チェック用）

    const placemarks = xmlDoc.querySelectorAll("Placemark");

    placemarks.forEach((pm) => {
      const nameEl = pm.querySelector("name");
      const name = nameEl ? nameEl.textContent.trim() : "名称なし";
      const folderNames = getAncestorFolderNames(pm);
      const folderPathStr = folderNames.join(" / ");

      const pointEl = pm.querySelector("Point > coordinates");
      const lineEl = pm.querySelector("LineString > coordinates");

      // 1. ポイントデータの振り分け
      if (pointEl) {
        const coord = parseSingleCoord(pointEl.textContent);
        if (!coord) return;

        // 事務所判定（名前に「事務所」が含まれるもの）
        if (name.includes("事務所")) {
          const uniqueKey = `${name}_${coord.lat.toFixed(6)}_${coord.lon.toFixed(6)}`;
          if (!officesMap.has(uniqueKey)) {
            officesMap.set(uniqueKey, { name, lat: coord.lat, lon: coord.lon });
          }
          officeEntries.push({ key: detectCourseInfo(folderNames, name).key, name, lat: coord.lat, lon: coord.lon });
          return;
        }

        // 橋・樋門判定（親フォルダに「樋門」または「橋梁」が含まれる）
        const isFacilityFolder = folderNames.some(
          (f) => f.includes("樋門") || f.includes("橋梁")
        );
        if (isFacilityFolder) {
          bridgesGates.push({ name, lat: coord.lat, lon: coord.lon });
          const cm = folderPathStr.match(/([A-ZＡ-Ｚ])コース/);
          facilityItems.push({
            name,
            lat: coord.lat,
            lon: coord.lon,
            course: cm ? toHalfWidth(cm[1]).toUpperCase() : "-",
            facility: folderNames.some((f) => f.includes("樋門")) ? "樋門" : "橋梁"
          });
          return;
        }

        // それ以外のポイントは出力から除外し、特記事項リストへ記録
        unknowns.push({ name, folder: folderPathStr, lat: coord.lat, lon: coord.lon });
      }

      // 2. ルート線（LineString）の収集（KMLのPlacemark順に、コース・季節ごとの通し番号を付ける）
      if (lineEl) {
        const coords = parseLineCoords(lineEl.textContent);
        const courseInfo = detectCourseInfo(folderNames, name);
        const lineStyle = resolveLineStyle(pm, styleDict);

        if (!coursesMap.has(courseInfo.key)) {
          coursesMap.set(courseInfo.key, {
            key: courseInfo.key,
            course: courseInfo.course,
            season: courseInfo.season,
            label: courseInfo.label,
            filename: courseInfo.filename,
            lines: []
          });
        }
        const bucket = coursesMap.get(courseInfo.key);
        bucket.lines.push({
          src: bucket.lines.length + 1,
          name: name,
          coords: coords,
          color: lineStyle.stroke,
          width: lineStyle.strokeWidth,
          opacity: lineStyle.strokeOpacity
        });
      }
    });

    // 解析（つなぎ直し・問題検出）
    const A = window.KawapatoAnalyze;
    const CFG = window.KAWAPATO_CONFIG;
    const results = {};
    const allIssues = [];
    const anyOffice = officesMap.size > 0 ? Array.from(officesMap.values())[0] : null;
    const officeByKey = new Map();
    officeEntries.forEach((o) => { if (!officeByKey.has(o.key)) officeByKey.set(o.key, o); });

    const sortedCourses = Array.from(coursesMap.values()).sort((a, b) =>
      a.filename.localeCompare(b.filename)
    );
    sortedCourses.forEach((c) => {
      let office = officeByKey.get(c.key) || null;
      if (!office && anyOffice) office = anyOffice;
      // 事務所の位置は基準の座標を優先（KML内の事務所は、見つからない場合の確認用）
      const officeUse = office ? { name: CFG.office.name, lat: CFG.office.lat, lon: CFG.office.lon } : null;
      if (c.course === "OTHER") {
        // コース名を判別できないフォルダは解析せず、従来どおり線をそのまま出す
        results[c.key] = null;
        return;
      }
      const r = A.analyzeCourse({ course: c.course, season: c.season, lines: c.lines, office: officeUse });
      results[c.key] = r;
      r.issues.forEach((i) => allIssues.push(i));
    });
    const facilityIssues = A.analyzeFacilities(facilityItems);
    facilityIssues.forEach((i) => allIssues.push(i));
    const issues = A.sortIssues(allIssues);
    lastAnalysis = {
      sourceName: sourceFilename,
      results: Object.fromEntries(Object.entries(results).filter(([, v]) => v)),
      issues: issues
    };

    // 出力ファイル生成
    generatedFiles = [];

    // ① bridges_gates.gpx（HTML水位表なし・最軽量）
    const bgGpxContent = buildGPX(bridgesGates, "bridges_gates");
    generatedFiles.push({
      path: "bridges_gates.gpx",
      filename: "bridges_gates.gpx",
      content: bgGpxContent,
      type: "application/gpx+xml",
      meta: `橋・樋門 ${bridgesGates.length}地点（最軽量）`,
      category: "gpx"
    });

    // ② offices.gpx（事務所）
    const officesList = Array.from(officesMap.values());
    if (officesList.length > 0) {
      const officeGpxContent = buildGPX(officesList, "offices");
      generatedFiles.push({
        path: "offices.gpx",
        filename: "offices.gpx",
        content: officeGpxContent,
        type: "application/gpx+xml",
        meta: `拠点・事務所 ${officesList.length}地点（重複統合済み）`,
        category: "gpx"
      });
    }

    // ③ コース別 GeoJSON（走る順・走る向き。issues と meta 付き）
    sortedCourses.forEach((c) => {
      const r = results[c.key];
      let geojsonObj;
      let metaText;
      if (r) {
        geojsonObj = {
          type: "FeatureCollection",
          name: c.label,
          meta: r.meta,
          issues: r.issues.map(serializeIssue),
          features: r.features
        };
        const runCount = r.meta.counts.run_lines + r.meta.counts.green_lines;
        metaText = `${c.label}（走行線 ${runCount}本・${r.meta.total_km.toFixed(1)}km・仮つなぎ ${r.meta.counts.connectors}か所）`;
      } else {
        geojsonObj = {
          type: "FeatureCollection",
          name: c.label,
          features: c.lines
            .filter((l) => l.coords.length >= 2)
            .map((l) => ({
              type: "Feature",
              properties: { name: l.name, course: c.label, stroke: l.color, "stroke-width": l.width, "stroke-opacity": l.opacity },
              geometry: { type: "LineString", coordinates: l.coords }
            }))
        };
        metaText = `${c.label}（線分 ${geojsonObj.features.length}本・未解析）`;
      }
      generatedFiles.push({
        path: c.filename,
        filename: c.filename,
        content: JSON.stringify(geojsonObj),
        type: "application/geo+json",
        meta: metaText,
        category: "geojson"
      });
    });

    renderUI(
      sourceFilename,
      bridgesGates.length,
      officesList.length,
      sortedCourses.length,
      unknowns
    );
    renderSummary();
  }

  // 親フォルダ名の配列を取得
  function getAncestorFolderNames(element) {
    const names = [];
    let curr = element.parentElement;
    while (curr) {
      if (curr.tagName === "Folder" || curr.tagName === "Document") {
        const n = curr.querySelector(":scope > name");
        if (n && n.textContent.trim()) {
          names.unshift(n.textContent.trim());
        }
      }
      curr = curr.parentElement;
    }
    return names;
  }

  // コース名・季節からファイル名とラベルを決定（季節はフォルダ名だけで判定する）
  function detectCourseInfo(folderNames, placemarkName) {
    const joined = folderNames.join(" ");
    const courseMatch = joined.match(/([A-ZＡ-Ｚ])コース/i);
    const courseLetter = courseMatch ? toHalfWidth(courseMatch[1]).toUpperCase() : "OTHER";

    let seasonEn = "all";
    let seasonJa = "";
    if (joined.includes("夏")) {
      seasonEn = "summer";
      seasonJa = "夏";
    } else if (joined.includes("冬")) {
      seasonEn = "winter";
      seasonJa = "冬";
    }

    if (courseLetter !== "OTHER" && seasonEn !== "all") {
      return {
        key: `${courseLetter}_${seasonEn}`,
        course: courseLetter,
        season: seasonEn,
        label: `${courseLetter}コース${seasonJa}`,
        filename: `course_${courseLetter}_${seasonEn}.geojson`
      };
    }
    if (courseLetter !== "OTHER") {
      return {
        key: `${courseLetter}_all`,
        course: "OTHER",
        season: seasonEn,
        label: `${courseLetter}コース`,
        filename: `course_${courseLetter}_all.geojson`
      };
    }

    const fallbackFolder = folderNames[folderNames.length - 1] || "course_other";
    const safeName = fallbackFolder.replace(/[\\/:*?"<>|]/g, "_");
    return {
      key: safeName,
      course: "OTHER",
      season: seasonEn,
      label: fallbackFolder,
      filename: `${safeName}.geojson`
    };
  }

  function toHalfWidth(str) {
    return str.replace(/[Ａ-Ｚａ-ｚ０-９]/g, (s) =>
      String.fromCharCode(s.charCodeAt(0) - 0xfee0)
    );
  }

  // 単一座標のパース ("lon,lat,alt" -> { lat, lon })
  function parseSingleCoord(text) {
    const parts = text.trim().split(",");
    if (parts.length < 2) return null;
    const lon = parseFloat(parts[0]);
    const lat = parseFloat(parts[1]);
    if (isNaN(lat) || isNaN(lon) || (lat === 0 && lon === 0)) return null;
    return { lat, lon };
  }

  // 線分座標群のパース ("lon,lat,alt lon,lat,alt..." -> [[lon, lat], ...])
  function parseLineCoords(text) {
    const tokens = text.trim().split(/\s+/);
    const coords = [];
    tokens.forEach((tok) => {
      const parts = tok.split(",");
      if (parts.length >= 2) {
        const lon = parseFloat(parts[0]);
        const lat = parseFloat(parts[1]);
        if (!isNaN(lat) && !isNaN(lon) && !(lat === 0 && lon === 0)) {
          coords.push([lon, lat]);
        }
      }
    });
    return coords;
  }

  // 最軽量GPXの生成（HTMLコメントなし）
  function buildGPX(waypoints, creatorName) {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<gpx version="1.1" creator="kawapato-conv (${creatorName})" xmlns="http://www.topografix.com/GPX/1/1">`
    ];
    waypoints.forEach((wp) => {
      lines.push(`  <wpt lat="${wp.lat}" lon="${wp.lon}">`);
      lines.push(`    <name>${escapeXml(wp.name)}</name>`);
      lines.push("  </wpt>");
    });
    lines.push("</gpx>");
    return lines.join("\n");
  }

  function escapeXml(unsafe) {
    return unsafe.replace(/[<>&'"]/g, (c) => {
      switch (c) {
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case "&":
          return "&amp;";
        case "'":
          return "&apos;";
        case '"':
          return "&quot;";
        default:
          return c;
      }
    });
  }

  // 画面描画
  function renderUI(sourceName, bgCount, officeCount, courseCount, unknowns) {
    showStatus(
      `変換完了：「${sourceName}」から 橋・樋門 ${bgCount}件 / 事務所 ${officeCount}件 / コース ${courseCount}本 を抽出しました。`,
      false
    );
    updateBadge("変換完了", "done");

    gpxList.innerHTML = "";
    geojsonList.innerHTML = "";

    generatedFiles.forEach((file) => {
      const li = document.createElement("li");
      li.className = "file-item";

      const infoDiv = document.createElement("div");
      infoDiv.className = "file-info";
      infoDiv.innerHTML = `
        <span class="file-name">${file.filename}</span>
        <span class="file-meta">${file.meta} (${formatBytes(new Blob([file.content]).size)})</span>
      `;

      const btn = document.createElement("button");
      btn.className = "btn btn-sm";
      btn.textContent = "保存";
      btn.addEventListener("click", () => downloadSingleFile(file));

      li.appendChild(infoDiv);
      li.appendChild(btn);

      if (file.category === "gpx") {
        gpxList.appendChild(li);
      } else {
        geojsonList.appendChild(li);
      }
    });

    // 特記事項（削除した未分類地点）の表示制御
    if (unknowns.length > 0) {
      unknownList.innerHTML = "";
      unknowns.forEach((u) => {
        const li = document.createElement("li");
        li.textContent = `${u.name}（フォルダ: ${u.folder || "なし"}）`;
        unknownList.appendChild(li);
      });
      warningCard.classList.remove("hidden");
    } else {
      warningCard.classList.add("hidden");
    }

    resultSection.classList.remove("hidden");
  }

  // 単一ファイルダウンロード
  function downloadSingleFile(file) {
    const blob = new Blob([file.content], { type: file.type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // 日付（端末のローカル日付）
  function dateStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  }

  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // issue を保存用の形にする（線は名前と通し番号だけ残す）
  function serializeIssue(i) {
    return {
      level: i.level,
      severity: i.severity,
      kind: i.kind,
      course: i.course,
      season: i.season,
      lines: i.lines.map((l) => ({ src: l.src, name: l.name })),
      message: i.message,
      distance_m: i.distance_m,
      location: i.location,
      action: i.action
    };
  }

  // ZIP一括ダウンロード（1つのフォルダに包む。報告書は別ダウンロード）
  const ZIP_FOLDER = "kawapato_courses";
  btnDownloadZip.addEventListener("click", async () => {
    if (generatedFiles.length === 0) return;
    const zip = new JSZip();
    generatedFiles.forEach((file) => {
      zip.file(`${ZIP_FOLDER}/${file.path}`, file.content);
    });
    const blob = await zip.generateAsync({ type: "blob" });
    saveBlob(blob, `${ZIP_FOLDER}_${dateStamp()}.zip`);
  });

  // 報告書（Excel）のダウンロード
  btnDownloadReport.addEventListener("click", async () => {
    if (!lastAnalysis) return;
    try {
      if (typeof ExcelJS === "undefined") {
        throw new Error("ExcelJSライブラリが読み込まれていません。ネット接続を確認してください。");
      }
      const d = new Date();
      const dateText = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const buf = await window.KawapatoReport.buildReportBuffer(ExcelJS, lastAnalysis.results, lastAnalysis.issues, {
        sourceName: lastAnalysis.sourceName,
        dateText
      });
      const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      saveBlob(blob, `kawapato_report_${dateStamp()}.xlsx`);
    } catch (err) {
      console.error(err);
      showStatus(`報告書の作成エラー：${err.message}`, true);
    }
  });

  // 変換結果の要約表示
  function renderSummary() {
    if (!summaryList || !lastAnalysis) return;
    const iss = lastAnalysis.issues;
    const nErr = iss.filter((i) => i.level === "error").length;
    const nWarn = iss.filter((i) => i.level === "warning").length;
    const nCrit = iss.filter((i) => i.severity === "critical").length;
    summaryList.innerHTML = "";
    const li = document.createElement("li");
    li.textContent = `error ${nErr}件 / warning ${nWarn}件（うち重大 ${nCrit}件）`;
    summaryList.appendChild(li);
    Object.values(lastAnalysis.results).forEach((r) => {
      const c = r.meta.counts;
      const e = iss.filter((i) => i.course === r.course && i.season === r.season);
      const x = document.createElement("li");
      x.textContent = `${r.label}：${r.meta.total_km.toFixed(1)}km / error ${e.filter((i) => i.level === "error").length}・warning ${e.filter((i) => i.level === "warning").length}（元の線 ${c.source_lines}本 → 走行線 ${c.run_lines}・緑 ${c.green_lines}・除外 ${c.excluded_lines}）`;
      summaryList.appendChild(x);
    });
  }

  function showStatus(msg, isError) {
    statusBar.textContent = msg;
    statusBar.classList.remove("hidden", "error");
    if (isError) statusBar.classList.add("error");
  }

  function updateBadge(text, state) {
    if (!statusBadge) return;
    statusBadge.textContent = text;
    statusBadge.className = `status-badge ${state}`;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    return (bytes / 1024).toFixed(1) + " KB";
  }
});

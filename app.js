const APP_INFO = {
  name: "kawapato_conv",
  version: "β0.7 (12/5)"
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
  const reportCard = document.getElementById("report-card");
  const dxfCard = document.getElementById("dxf-card");
  const dxfList = document.getElementById("dxf-list");
  const zipNote = document.getElementById("zip-note");

  let generatedFiles = []; // { path, filename, content, type, meta, category }
  let lastAnalysis = null; // { sourceName, results, issues }（KMZの解析。報告書に使う）
  let busy = false;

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
      handleFiles(e.dataTransfer.files);
    }
  });

  fileInput.addEventListener("change", (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFiles(e.target.files);
    }
  });

  const extOf = (name) => name.split(".").pop().toLowerCase();

  // メイン処理：KMZ / KML と DXF（複数可、ZIPにまとめたものも可）を読み込む
  async function handleFiles(fileList) {
    if (busy) return;
    const files = Array.from(fileList);
    const kmzFiles = files.filter((f) => ["kmz", "kml"].includes(extOf(f.name)));
    const dxfFiles = files.filter((f) => extOf(f.name) === "dxf");
    const zipFiles = files.filter((f) => extOf(f.name) === "zip");
    const others = files.filter((f) => !["kmz", "kml", "dxf", "zip"].includes(extOf(f.name)));

    if (kmzFiles.length + dxfFiles.length + zipFiles.length === 0) {
      showStatus("エラー：.kmz / .kml / .dxf（または .dxf を入れた .zip）を選択してください。", true);
      updateBadge("形式エラー", "error");
      return;
    }
    if (kmzFiles.length > 1) {
      showStatus("エラー：KMZ（KML）は1つだけ選んでください。", true);
      updateBadge("形式エラー", "error");
      return;
    }

    busy = true;
    updateBadge("解析中...", "working");
    resultSection.classList.add("hidden");
    lastAnalysis = null;
    const dxfResults = []; // { fileName, ok, key, label, result?, error?, notices }

    try {
      // 1) KMZ（橋・樋門・事務所・コース・報告書）
      let kmz = null;
      if (kmzFiles.length === 1) {
        const file = kmzFiles[0];
        showStatus(`「${file.name}」を解析中...`, false);
        const ext = extOf(file.name);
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
        kmz = parseAndConvertKML(kmlText, file.name);
      }

      // 2) DXF（ZIPの中のDXFも順に読む。メモリを節約するため1つずつ取り出す）
      const jobs = dxfFiles.map((f) => ({ name: f.name, getBlob: async () => f }));
      for (const zf of zipFiles) {
        if (typeof JSZip === "undefined") throw new Error("JSZipライブラリが読み込まれていません。ネット接続を確認してください。");
        showStatus(`「${zf.name}」を開いています...`, false);
        const zip = await JSZip.loadAsync(zf);
        Object.values(zip.files)
          .filter((e) => !e.dir && e.name.toLowerCase().endsWith(".dxf"))
          .sort((a, b) => a.name.localeCompare(b.name))
          .forEach((e) => jobs.push({ name: e.name.split("/").pop(), getBlob: () => e.async("blob") }));
      }
      const seenKeys = new Set();
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        const cf = window.KawapatoDxfCourse.courseFromFileName(job.name);
        if (!cf) {
          dxfResults.push({ fileName: job.name, ok: false, error: "ファイル名からコースと季節がわからないため、読み飛ばした（a_s、b_w のような名前にしてください）", notices: [] });
          continue;
        }
        if (seenKeys.has(cf.key)) {
          dxfResults.push({ fileName: job.name, ok: false, key: cf.key, label: cf.label, error: `${cf.label}のDXFが複数あるため、2つ目以降は読み飛ばした`, notices: [], duplicate: true });
          continue;
        }
        seenKeys.add(cf.key);
        const head = `${job.name}（${i + 1}/${jobs.length}）`;
        showStatus(`${head} を準備中...`, false);
        const blob = await job.getBlob();
        const parsed = await window.KawapatoDxf.parse(blob, {
          keepLayer: window.KawapatoDxfCourse.keepLayer,
          onProgress: (r) => showStatus(`${head} を読み込み中... ${Math.round(r * 100)}%`, false)
        });
        const kmzRes = kmz && kmz.results[cf.key];
        const kmzFeatures = kmzRes ? kmzRes.features.filter((f) => f.properties.kind === "line") : null;
        const r = window.KawapatoDxfCourse.buildCourse(parsed, { course: cf.course, season: cf.season, fileName: job.name, kmzFeatures });
        dxfResults.push(Object.assign({ fileName: job.name }, r.ok
          ? { ok: true, key: r.key, label: r.label, result: r, notices: r.notices }
          : { ok: false, key: r.key, label: r.label, error: r.error, notices: r.notices }));
      }

      // 3) 出力ファイルをまとめる（同じコースは DXF を優先。DXFがエラーなら KMZ）
      buildOutputs(kmz, dxfResults);
      renderUI(kmz, dxfResults);
      if (kmz) renderSummary();
    } catch (err) {
      console.error(err);
      showStatus(`変換エラー：${err.message}`, true);
      updateBadge("変換エラー", "error");
    } finally {
      busy = false;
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

    return {
      sourceName: sourceFilename,
      bridgesGates,
      officesList: Array.from(officesMap.values()),
      unknowns,
      sortedCourses,
      results,
      issues
    };
  }

  // 出力ファイルをまとめる
  // kmz: parseAndConvertKML の戻り値（なければ null）、dxfResults: DXFごとの結果
  function buildOutputs(kmz, dxfResults) {
    generatedFiles = [];

    if (kmz) {
      // ① bridges_gates.gpx（HTML水位表なし・最軽量）
      generatedFiles.push({
        path: "bridges_gates.gpx",
        filename: "bridges_gates.gpx",
        content: buildGPX(kmz.bridgesGates, "bridges_gates"),
        type: "application/gpx+xml",
        meta: `橋・樋門 ${kmz.bridgesGates.length}地点（最軽量）`,
        category: "gpx"
      });

      // ② offices.gpx（事務所）
      if (kmz.officesList.length > 0) {
        generatedFiles.push({
          path: "offices.gpx",
          filename: "offices.gpx",
          content: buildGPX(kmz.officesList, "offices"),
          type: "application/gpx+xml",
          meta: `拠点・事務所 ${kmz.officesList.length}地点（重複統合済み）`,
          category: "gpx"
        });
      }
    }

    // ③ コース別 GeoJSON（走る順・走る向き。issues と meta 付き）。同じコースは DXF を優先
    const courses = new Map(); // filename -> { filename, content, meta }
    if (kmz) {
      kmz.sortedCourses.forEach((c) => {
        const r = kmz.results[c.key];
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
          metaText = `${c.label}【KMZ】（走行線 ${runCount}本・${r.meta.total_km.toFixed(1)}km・仮つなぎ ${r.meta.counts.connectors}か所）`;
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
          metaText = `${c.label}【KMZ】（線分 ${geojsonObj.features.length}本・未解析）`;
        }
        courses.set(c.filename, { filename: c.filename, content: JSON.stringify(geojsonObj), meta: metaText });
      });
    }
    dxfResults.forEach((d) => {
      if (!d.ok) {
        const fn = d.key ? `course_${d.key}.geojson` : null;
        d.fallback = !!(fn && courses.has(fn) && !d.duplicate);
        return;
      }
      const r = d.result;
      const fn = `course_${r.key}.geojson`;
      const geojsonObj = {
        type: "FeatureCollection",
        name: r.label,
        meta: r.meta,
        issues: r.issues.map(serializeIssue),
        features: r.features
      };
      d.replacedKmz = courses.has(fn);
      courses.set(fn, {
        filename: fn,
        content: JSON.stringify(geojsonObj),
        meta: `${r.label}【図面】（線 ${r.features.length}本・${r.meta.total_km.toFixed(1)}km）`
      });
    });
    Array.from(courses.values())
      .sort((a, b) => a.filename.localeCompare(b.filename))
      .forEach((c) => {
        generatedFiles.push({
          path: c.filename,
          filename: c.filename,
          content: c.content,
          type: "application/geo+json",
          meta: c.meta,
          category: "geojson"
        });
      });

    lastAnalysis = kmz
      ? {
          sourceName: kmz.sourceName,
          results: Object.fromEntries(Object.entries(kmz.results).filter(([, v]) => v)),
          issues: kmz.issues
        }
      : null;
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
      `<gpx version="1.1" creator="kawapato_conv (${creatorName})" xmlns="http://www.topografix.com/GPX/1/1">`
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
  function renderUI(kmz, dxfResults) {
    const courseCount = generatedFiles.filter((f) => f.category === "geojson").length;
    const dxfOk = dxfResults.filter((d) => d.ok).length;
    const dxfNg = dxfResults.length - dxfOk;
    const parts = [];
    if (kmz) parts.push(`「${kmz.sourceName}」から 橋・樋門 ${kmz.bridgesGates.length}件 / 事務所 ${kmz.officesList.length}件`);
    if (dxfResults.length) parts.push(`図面 ${dxfOk}件${dxfNg ? `（エラー ${dxfNg}件）` : ""}`);
    showStatus(`変換完了：${parts.join("、")}。コース ${courseCount}本を出力します。`, false);
    updateBadge(dxfNg ? "一部エラー" : "変換完了", dxfNg ? "error" : "done");
    const unknowns = kmz ? kmz.unknowns : [];

    // 図面（DXF）の結果
    dxfList.innerHTML = "";
    dxfResults.forEach((d) => {
      const li = document.createElement("li");
      li.className = "dxf-item" + (d.ok ? "" : " dxf-error");
      const head = document.createElement("div");
      head.className = "dxf-head";
      if (d.ok) {
        const m = d.result.meta;
        const dir = m.direction.method === "arrows" ? "向きは矢印で決定" : (m.direction.method === "kmz" ? "向きはKMZに合わせた" : "向きは未確定");
        head.textContent = `${d.fileName} → ${d.label}：線 ${d.result.features.length}本・${m.total_km.toFixed(1)}km・計算 ${m.total_hours.toFixed(2)}時間（${dir}）${d.replacedKmz ? "　※KMZのコースの代わりに使用" : ""}`;
      } else {
        const after = d.duplicate ? "" : (d.fallback ? "→ このコースはKMZの線を使います" : (d.key ? "→ このコースは出力されません" : ""));
        head.textContent = `${d.fileName}${d.label ? ` → ${d.label}` : ""}：エラー　${d.error}　${after}`;
      }
      li.appendChild(head);
      (d.notices || []).forEach((n) => {
        const s = document.createElement("div");
        s.className = `dxf-note ${n.level}`;
        s.textContent = `・${n.text}`;
        li.appendChild(s);
      });
      dxfList.appendChild(li);
    });
    dxfCard.classList.toggle("hidden", dxfResults.length === 0);
    reportCard.classList.toggle("hidden", !kmz);
    zipNote.classList.toggle("hidden", !!kmz);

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

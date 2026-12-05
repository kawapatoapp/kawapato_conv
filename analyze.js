/* kawapato-conv 解析部（画面にも Excel にも依存しない）
 * 入力：KMLから取り出した線のリスト → 出力：走る順に並べた GeoJSON、issues、meta */
(function (g) {
  "use strict";

  const CFG = g.KAWAPATO_CONFIG || (typeof require !== "undefined" ? require("./config.js") : null);
  const TH = CFG.thresholds;

  // ---------- 幾何ユーティリティ ----------
  const R_EARTH = 6371008.8;
  const RAD = Math.PI / 180;

  function hav(a, b) { // a, b = [lon, lat]
    const dLat = (b[1] - a[1]) * RAD;
    const dLon = (b[0] - a[0]) * RAD;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function lineLength(coords) {
    let sum = 0;
    for (let i = 1; i < coords.length; i++) sum += hav(coords[i - 1], coords[i]);
    return sum;
  }

  // 近傍判定用の平面座標（岩見沢周辺の固定原点。距離の近さを見るだけなので十分）
  const LAT0 = 43.25;
  const KX = 111320 * Math.cos(LAT0 * RAD);
  const KY = 110574;
  function xy(c) { return [c[0] * KX, c[1] * KY]; }

  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx, qy = ay + t * dy;
    return Math.hypot(px - qx, py - qy);
  }

  function makePoly(coords) {
    const pts = coords.map(xy);
    const segs = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      segs.push([a[0], a[1], b[0], b[1], Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])]);
    }
    return { pts, segs };
  }

  function nearPoly(p, poly, tol) {
    for (const s of poly.segs) {
      if (p[0] < s[4] - tol || p[0] > s[5] + tol || p[1] < s[6] - tol || p[1] > s[7] + tol) continue;
      if (segDist(p[0], p[1], s[0], s[1], s[2], s[3]) <= tol) return true;
    }
    return false;
  }

  function fracNear(polyA, polyB, tol) {
    if (polyA.pts.length === 0) return 0;
    let n = 0;
    for (const p of polyA.pts) if (nearPoly(p, polyB, tol)) n++;
    return n / polyA.pts.length;
  }

  function fracNearAny(polyA, polys, tol) {
    if (polyA.pts.length === 0) return 0;
    let n = 0;
    for (const p of polyA.pts) {
      for (const pb of polys) {
        if (nearPoly(p, pb, tol)) { n++; break; }
      }
    }
    return n / polyA.pts.length;
  }

  // ---------- 色の判定 ----------
  function hexToRgb(hex) {
    const h = hex.replace("#", "");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function hueOf(rgb) {
    const [r, gg, b] = rgb;
    const max = Math.max(r, gg, b), min = Math.min(r, gg, b), d = max - min;
    if (d === 0) return null;
    let h;
    if (max === r) h = ((gg - b) / d) % 6;
    else if (max === gg) h = (b - r) / d + 2;
    else h = (r - gg) / d + 4;
    h *= 60;
    return h < 0 ? h + 360 : h;
  }

  function hueDiff(a, b) {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  const CLASS_HUE = CFG.classes.map((c) => ({ cls: c, hue: hueOf(hexToRgb(c.color)) }));

  // 戻り値 status: exact（基準色どおり）/ swing（揺れ・吸収）/ far（遠い・仮置き）/ error（判別不能）
  function classifyColor(hex) {
    if (!hex) return { status: "error", reason: "none" };
    const rgb = hexToRgb(hex);
    const chroma = Math.max(...rgb) - Math.min(...rgb);
    if (chroma < TH.minChroma) return { status: "error", reason: "achromatic" };
    const hue = hueOf(rgb);
    const ranked = CLASS_HUE.map((e) => ({ cls: e.cls, diff: hueDiff(hue, e.hue) })).sort((a, b) => a.diff - b.diff);
    if (ranked[1].diff - ranked[0].diff < TH.hueTie) {
      return { status: "error", reason: "tie", a: ranked[0], b: ranked[1], hue };
    }
    const best = ranked[0];
    if (hex === best.cls.color) return { status: "exact", cls: best.cls, diff: best.diff, hue };
    if (best.diff <= TH.hueTolerance) return { status: "swing", cls: best.cls, diff: best.diff, hue };
    return { status: "far", cls: best.cls, diff: best.diff, hue };
  }

  function speedOf(cls, course, season) {
    if (!cls) return null;
    const o = CFG.speedOverrides[`${course}_${season}`];
    return o && o[cls.id] ? o[cls.id] : cls.speed;
  }

  // ---------- 表記ユーティリティ ----------
  function latlon(c) { return `${c[1].toFixed(6)}, ${c[0].toFixed(6)}`; }
  function lbl(l) { return `${l.name}(#${l.src})`; }
  function lblList(arr) { return arr.map(lbl).join("、"); }
  function round1(v) { return Math.round(v * 10) / 10; }

  // ---------- 1コース・1季節の解析 ----------
  // input: { course:"A", season:"summer", lines:[{src,name,coords,color,width,opacity}], office:{lat,lon,name}|null }
  function analyzeCourse(input) {
    const { course, season } = input;
    const seasonJa = CFG.seasonJa[season] || "";
    const label = `${course}コース${seasonJa}`;
    const issues = [];
    const base = { course, season };
    function add(level, kind, o) {
      issues.push(Object.assign({ level, severity: null, kind, course, season, lines: [], message: "", distance_m: null, location: null, action: "" }, o));
    }

    const sourceCount = input.lines.length;

    // 1) 除外：座標が空・2点未満 / 幅の指定がない（ゴミ線）
    const excluded = [];
    const cand = [];
    input.lines.forEach((l) => {
      if (!l.coords || l.coords.length < 2) {
        excluded.push(l);
        add("warning", "除外(座標が空)", {
          lines: [l],
          message: `座標が空、または2点未満の線のため、除外した（${lbl(l)}）`,
          action: "除外"
        });
        return;
      }
      if (l.width == null) {
        const len = lineLength(l.coords);
        excluded.push(l);
        add("warning", "除外(ゴミ線)", {
          lines: [l],
          message: `幅の指定がない線（${Math.round(len)}m）をゴミ線として除外した（${lbl(l)}）`,
          distance_m: Math.round(len),
          location: latlon(l.coords[0]),
          action: "除外"
        });
        return;
      }
      cand.push(l);
    });

    // 2) 色の判定・太さの補正
    const swings = new Map();   // 色コード → { cls, lines }
    const widthFix = new Map(); // `${cls.id}_${width}` → { cls, width, lines }
    cand.forEach((l) => {
      const res = classifyColor(l.color);
      l.cls = res.cls || null;
      l.colorStatus = res.status;
      if (res.status === "error") {
        let msg;
        if (res.reason === "none") msg = "色の指定がないため、区分を決められない";
        else if (res.reason === "achromatic") msg = `色 ${l.color} は色合いがない（灰色など）ため、区分を決められない`;
        else msg = `色 ${l.color} は ${res.a.cls.mark}${res.a.cls.colorName}（差${Math.round(res.a.diff)}°）と ${res.b.cls.mark}${res.b.cls.colorName}（差${Math.round(res.b.diff)}°）のどちらか判別できない`;
        add("error", "色(判別不能)", {
          lines: [l],
          message: `${msg}。時間の計算に使えない（${lbl(l)}）`,
          location: latlon(l.coords[0]),
          action: "未解決"
        });
      } else if (res.status === "far") {
        add("warning", "色(吸収できない)", {
          lines: [l],
          message: `色 ${l.color} は基準色から遠い（最寄りの色合いは${res.cls.mark}${res.cls.colorName}、差${Math.round(res.diff)}°）。${res.cls.mark}とみなして仮置きした（${lbl(l)}）`,
          location: latlon(l.coords[0]),
          action: `${res.cls.mark}とみなした`
        });
      } else if (res.status === "swing") {
        if (!swings.has(l.color)) swings.set(l.color, { cls: res.cls, lines: [] });
        swings.get(l.color).lines.push(l);
      }
      if (l.cls && l.width !== l.cls.width) {
        const k = `${l.cls.id}_${l.width}`;
        if (!widthFix.has(k)) widthFix.set(k, { cls: l.cls, width: l.width, lines: [] });
        widthFix.get(k).lines.push(l);
      }
    });
    swings.forEach((v, color) => {
      add("warning", "色(揺れ)", {
        lines: v.lines,
        message: `色 ${color} が${v.lines.length}本。${v.cls.mark}${v.cls.colorName}（${v.cls.color}）とみなした。線：${lblList(v.lines)}`,
        location: latlon(v.lines[0].coords[0]),
        action: `${v.cls.mark}とみなした`
      });
    });
    widthFix.forEach((v) => {
      add("warning", "太さ", {
        lines: v.lines,
        message: `${v.cls.mark}${v.cls.colorName}の線で、太さが${v.width}（基準は${v.cls.width}）が${v.lines.length}本。基準に直した。線：${lblList(v.lines)}`,
        location: latlon(v.lines[0].coords[0]),
        action: "基準の太さに直した"
      });
    });

    // 3) 事務所
    const office = input.office || null;
    const officePt = office ? [office.lon, office.lat] : null;
    if (!office) {
      add("error", "事務所なし", {
        message: "事務所の地点が見つからない。起点・終点を事務所にできない",
        action: "未解決"
      });
    }

    // 4) 向きの決定（描いた順に進め、全体の空きが最小になる向きを選ぶ）
    const n = cand.length;
    const lines = cand;
    function entryPt(i, s) { const c = lines[i].coords; return s === 0 ? c[0] : c[c.length - 1]; }
    function exitPt(i, s) { const c = lines[i].coords; return s === 0 ? c[c.length - 1] : c[0]; }
    const dirs = new Array(n).fill(0);
    if (n > 0) {
      const EPS = 1e-6;
      const dp = [], bk = [];
      dp[0] = [0, 1].map((s) => (officePt ? hav(officePt, entryPt(0, s)) : 0) + (s ? EPS : 0));
      bk[0] = [-1, -1];
      for (let i = 1; i < n; i++) {
        dp[i] = []; bk[i] = [];
        for (let s = 0; s < 2; s++) {
          let best = Infinity, bp = 0;
          for (let p = 0; p < 2; p++) {
            const v = dp[i - 1][p] + hav(exitPt(i - 1, p), entryPt(i, s));
            if (v < best - 1e-9) { best = v; bp = p; }
          }
          dp[i][s] = best + (s ? EPS : 0);
          bk[i][s] = bp;
        }
      }
      const endCost = [0, 1].map((s) => dp[n - 1][s] + (officePt ? hav(exitPt(n - 1, s), officePt) : 0));
      let s = endCost[1] < endCost[0] - 1e-9 ? 1 : 0;
      for (let i = n - 1; i >= 0; i--) { dirs[i] = s; s = bk[i][s]; }
    }

    // 向きをそろえた座標と、各線の空き
    const oriented = lines.map((l, i) => (dirs[i] === 0 ? l.coords.slice() : l.coords.slice().reverse()));
    const gapBefore = oriented.map((c, i) => {
      if (i === 0) return officePt ? hav(officePt, c[0]) : 0;
      const prev = oriented[i - 1];
      return hav(prev[prev.length - 1], c[0]);
    });
    const gapEnd = n > 0 && officePt ? hav(oriented[n - 1][oriented[n - 1].length - 1], officePt) : 0;

    // 5) 往復の寄り道（隣り合う2本が重なる）
    const polys = lines.map((l) => makePoly(l.coords));
    const detourId = new Array(n).fill(null);
    const detourLeg = new Array(n).fill(null);
    let detourCount = 0;
    for (let i = 0; i + 1 < n; i++) {
      const a = fracNear(polys[i], polys[i + 1], TH.detourNearM);
      if (a < TH.detourRatio) continue;
      const b = fracNear(polys[i + 1], polys[i], TH.detourNearM);
      if (b < TH.detourRatio) continue;
      detourCount++;
      detourId[i] = detourCount; detourLeg[i] = "out";
      detourId[i + 1] = detourCount; detourLeg[i + 1] = "back";
      i++;
    }

    // 6) 空きの分類と報告
    let autoCount = 0;
    const connectors = [];
    function classifyGap(m) { return m <= TH.autoGapM ? "auto" : (m <= TH.checkGapM ? "check" : "critical"); }

    if (n > 0 && officePt) {
      const g0 = gapBefore[0];
      if (classifyGap(g0) === "auto") autoCount++;
      else {
        const crit = classifyGap(g0) === "critical";
        connectors.push({ idx: 0, from: "office", to: lines[0].src, a: officePt, b: oriented[0][0], m: g0, level: classifyGap(g0) });
        add("warning", "事務所の空き", {
          severity: crit ? "critical" : null,
          lines: [lines[0]],
          message: `${crit ? "重大：" : ""}事務所と1本目の線の始点（${lbl(lines[0])}）が${Math.round(g0)}m離れている。直線で仮つなぎした`,
          distance_m: Math.round(g0),
          location: latlon(oriented[0][0]),
          action: "仮つなぎ"
        });
      }
    }
    for (let i = 1; i < n; i++) {
      const m = gapBefore[i];
      const cls = classifyGap(m);
      if (cls === "auto") { autoCount++; continue; }
      const prev = oriented[i - 1];
      const exitC = prev[prev.length - 1];
      connectors.push({ idx: i, from: lines[i - 1].src, to: lines[i].src, a: exitC, b: oriented[i][0], m, level: cls });
      add("warning", "線の空き", {
        severity: cls === "critical" ? "critical" : null,
        lines: [lines[i - 1], lines[i]],
        message: `${cls === "critical" ? "重大：" : ""}${Math.round(m)}m離れている。直線で仮つなぎした`,
        distance_m: Math.round(m),
        location: latlon(exitC),
        action: "仮つなぎ"
      });
    }
    if (n > 0 && officePt) {
      const m = gapEnd;
      const cls = classifyGap(m);
      if (cls === "auto") autoCount++;
      else {
        const last = oriented[n - 1];
        const exitC = last[last.length - 1];
        connectors.push({ idx: n, from: lines[n - 1].src, to: "office", a: exitC, b: officePt, m, level: cls });
        add("warning", "事務所の空き", {
          severity: cls === "critical" ? "critical" : null,
          lines: [lines[n - 1]],
          message: `${cls === "critical" ? "重大：" : ""}最後の線の終点（${lbl(lines[n - 1])}）と事務所が${Math.round(m)}m離れている。直線で仮つなぎした`,
          distance_m: Math.round(m),
          location: latlon(exitC),
          action: "仮つなぎ"
        });
      }
    }

    // 7) 行ったっきり（重大な空きの手前の端に、300m以内に続く線がない）
    const allEnds = [];
    oriented.forEach((c, i) => {
      allEnds.push({ line: i, pt: c[0] });
      allEnds.push({ line: i, pt: c[c.length - 1] });
    });
    connectors.forEach((cn) => {
      if (cn.level !== "critical" || cn.from === "office") return;
      const i = cn.idx - 1; // 空きの手前の線
      if (i < 0 || i >= n) return;
      const hasNext = allEnds.some((e) => e.line !== i && hav(e.pt, cn.a) <= TH.deadEndM)
        || (officePt && hav(officePt, cn.a) <= TH.deadEndM);
      if (!hasNext) {
        add("warning", "行き止まり(戻りなし)", {
          lines: [lines[i]],
          message: `線の終点の${TH.deadEndM}m以内に続く線がない行ったっきり（${lbl(lines[i])}）。戻りは足していない`,
          location: latlon(cn.a),
          action: "報告のみ"
        });
      }
    });

    // 8) 分かれ道（往復や複数回の通過で説明できない、3本以上の端の集まり）
    const ends = [];
    for (let i = 0; i < n; i++) {
      const c = oriented[i];
      ends.push({ line: i, kind: "s", pt: c[0], nb: i === 0 ? (officePt ? "O_out" : null) : { line: i - 1, kind: "e" } });
      ends.push({ line: i, kind: "e", pt: c[c.length - 1], nb: i === n - 1 ? (officePt ? "O_in" : null) : { line: i + 1, kind: "s" } });
    }
    if (officePt && n > 0) {
      ends.push({ line: -1, kind: "O_out", pt: officePt, nb: { line: 0, kind: "s" } });
      ends.push({ line: -2, kind: "O_in", pt: officePt, nb: { line: n - 1, kind: "e" } });
    }
    const parent = ends.map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (let i = 0; i < ends.length; i++) {
      for (let j = i + 1; j < ends.length; j++) {
        if (hav(ends[i].pt, ends[j].pt) <= TH.junctionM) parent[find(i)] = find(j);
      }
    }
    const clusters = new Map();
    ends.forEach((e, i) => { const r = find(i); if (!clusters.has(r)) clusters.set(r, []); clusters.get(r).push(i); });
    const endIndex = new Map();
    ends.forEach((e, i) => endIndex.set(`${e.line}_${e.kind}`, i));
    clusters.forEach((members) => {
      const real = members.filter((i) => ends[i].line >= 0);
      if (real.length < TH.junctionMinEnds) return;
      const set = new Set(members);
      const unexplained = members.some((i) => {
        const e = ends[i];
        if (e.nb == null) return false;
        const nbKey = typeof e.nb === "string" ? (e.nb === "O_out" ? "-1_O_out" : "-2_O_in") : `${e.nb.line}_${e.nb.kind}`;
        const j = endIndex.get(nbKey);
        return j === undefined ? false : !set.has(j);
      });
      if (!unexplained) return;
      const ls = Array.from(new Set(real.map((i) => ends[i].line))).sort((a, b) => a - b).map((i) => lines[i]);
      const p0 = ends[real[0]].pt;
      add("warning", "分かれ道(要確認)", {
        lines: ls,
        message: `${real.length}本の端が${TH.junctionM}m以内に集まり、描いた順でつながらない端がある（描いた順で進めた）。線：${lblList(ls)}`,
        location: latlon(p0),
        action: "描いた順で進めた"
      });
    });

    // 9) 緑
    const greens = lines.map((l, i) => ({ l, i })).filter((x) => x.l.cls && x.l.cls.id === 5);
    if (season === "summer" && greens.length > 0) {
      add("warning", "夏の緑", {
        lines: greens.map((x) => x.l),
        message: `夏のデータに緑（⑤徒歩）の線が${greens.length}本ある。線：${lblList(greens.map((x) => x.l))}`,
        location: latlon(greens[0].l.coords[0]),
        action: "報告のみ"
      });
    }
    greens.forEach(({ l, i }) => {
      const others = polys.filter((_, k) => k !== i && lines[k].cls && lines[k].cls.id !== 5);
      const f = fracNearAny(polys[i], others, TH.greenOverlapM);
      if (f >= TH.detourRatio) {
        add("warning", "緑と走行線の重なり", {
          lines: [l],
          message: `緑の線（${lbl(l)}）の${Math.round(f * 100)}%が走行線と${TH.greenOverlapM}m以内で重なる（二重計上の疑い）`,
          location: latlon(l.coords[0]),
          action: "報告のみ"
        });
      }
    });

    // 10) 線名の重複
    const byName = new Map();
    input.lines.forEach((l) => {
      if (!l.name) return;
      if (!byName.has(l.name)) byName.set(l.name, []);
      byName.get(l.name).push(l);
    });
    byName.forEach((arr, name) => {
      if (arr.length < 2) return;
      const first = arr.find((l) => l.coords && l.coords.length > 0) || arr[0];
      add("warning", "線名の重複", {
        lines: arr,
        message: `同じ名前「${name}」が${arr.length}本ある（通し番号 ${arr.map((l) => l.src).join(", ")}）`,
        location: first.coords && first.coords.length ? latlon(first.coords[0]) : null,
        action: "報告のみ"
      });
    });

    // 11) 出力 feature（走る順）
    const features = [];
    const classOf = (l) => (l.cls ? l.cls.id : null);
    const kmByClass = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, unknown: 0 };
    let reversed = 0;
    let seqNo = 0;
    const connByIdx = new Map(connectors.map((c) => [c.idx, c]));
    function pushConnector(cn) {
      features.push({
        type: "Feature",
        properties: {
          kind: "connector",
          name: "仮つなぎ",
          course: label,
          from: cn.from,
          to: cn.to,
          length_m: Math.round(cn.m * 10) / 10,
          level: cn.level === "critical" ? "critical" : "check",
          stroke: "#808080",
          "stroke-width": 3,
          "stroke-opacity": 1
        },
        geometry: { type: "LineString", coordinates: [cn.a, cn.b] }
      });
    }
    for (let i = 0; i < n; i++) {
      if (connByIdx.has(i)) pushConnector(connByIdx.get(i));
      const l = lines[i];
      const len = lineLength(l.coords);
      if (l.cls) kmByClass[l.cls.id] += len / 1000; else kmByClass.unknown += len / 1000;
      if (dirs[i] === 1) reversed++;
      seqNo++;
      features.push({
        type: "Feature",
        properties: {
          kind: "line",
          seq: seqNo,
          src: l.src,
          name: l.name,
          course: label,
          class: classOf(l),
          speed_kmh: speedOf(l.cls, course, season),
          dir: dirs[i] === 0 ? "fwd" : "rev",
          gap_before_m: round1(gapBefore[i]),
          detour: detourId[i],
          leg: detourLeg[i],
          stroke: l.cls ? l.cls.color : l.color,
          "stroke-width": l.cls ? l.cls.width : l.width,
          "stroke-opacity": l.opacity == null ? 1 : l.opacity
        },
        geometry: { type: "LineString", coordinates: oriented[i] }
      });
    }
    if (connByIdx.has(n)) pushConnector(connByIdx.get(n));

    const hoursByClass = {};
    let totalHours = 0;
    for (let k = 1; k <= 5; k++) {
      const cls = CFG.classes[k - 1];
      const sp = speedOf(cls, course, season);
      const h = kmByClass[k] / sp;
      hoursByClass[k] = h;
      totalHours += h;
    }
    const greenLines = greens.length;
    const meta = {
      tool: "kawapato-conv",
      course,
      season,
      label,
      office: office ? { name: office.name, lat: office.lat, lon: office.lon } : null,
      counts: {
        source_lines: sourceCount,
        run_lines: n - greenLines,
        green_lines: greenLines,
        excluded_lines: excluded.length,
        connectors: connectors.length,
        auto_connected: autoCount,
        reversed,
        detour_pairs: detourCount
      },
      km_by_class: kmByClass,
      total_km: kmByClass[1] + kmByClass[2] + kmByClass[3] + kmByClass[4] + kmByClass[5] + kmByClass.unknown,
      hours_by_class: hoursByClass,
      total_hours: totalHours,
      end_gap_m: round1(gapEnd),
      thresholds: TH
    };

    return { key: `${course}_${season}`, course, season, label, features, issues, meta, officeEnds50: countOfficeEnds(oriented, officePt) };
  }

  // 事務所から50m以内にある線の端の数（検算用）
  function countOfficeEnds(oriented, officePt) {
    if (!officePt) return 0;
    let c = 0;
    oriented.forEach((cs) => {
      if (hav(cs[0], officePt) <= TH.autoGapM) c++;
      if (hav(cs[cs.length - 1], officePt) <= TH.autoGapM) c++;
    });
    return c;
  }

  // ---------- 橋・樋門の同名 ----------
  // items: [{ name, lat, lon, course, facility:"橋梁"|"樋門" }]
  function analyzeFacilities(items) {
    const issues = [];
    const byName = new Map();
    items.forEach((it) => {
      if (!it.name) return;
      if (!byName.has(it.name)) byName.set(it.name, []);
      byName.get(it.name).push(it);
    });
    byName.forEach((arr, name) => {
      if (arr.length < 2) return;
      let maxD = 0;
      for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
          maxD = Math.max(maxD, hav([arr[i].lon, arr[i].lat], [arr[j].lon, arr[j].lat]));
        }
      }
      const courses = Array.from(new Set(arr.map((a) => a.course))).sort();
      const facilities = Array.from(new Set(arr.map((a) => a.facility))).join("・");
      const sameCourse = courses.length < arr.length ? "（同じコース内の重複あり）" : "";
      issues.push({
        level: "warning", severity: null, kind: "橋・樋門の同名",
        course: courses.join(","), season: null, lines: [], facilityName: name,
        message: `同じ名前の${facilities}が${arr.length}件（コース ${courses.join(", ")}）${sameCourse}。最大${Math.round(maxD)}m離れている`,
        distance_m: Math.round(maxD),
        location: `${arr[0].lat.toFixed(6)}, ${arr[0].lon.toFixed(6)}`,
        action: "報告のみ"
      });
    });
    return issues;
  }

  // ---------- 並べ替え（重大 → error → warning） ----------
  const KIND_ORDER = [
    "線の空き", "事務所の空き", "事務所なし", "行き止まり(戻りなし)", "分かれ道(要確認)",
    "色(判別不能)", "色(吸収できない)", "除外(座標が空)", "除外(ゴミ線)", "色(揺れ)", "太さ",
    "夏の緑", "緑と走行線の重なり", "線名の重複", "橋・樋門の同名"
  ];
  function rank(i) { return i.level === "warning" && i.severity === "critical" ? 0 : (i.level === "error" ? 1 : 2); }
  function sortIssues(list) {
    const ci = (c) => { const k = CFG.courseOrder.indexOf((c || "").split(",")[0]); return k < 0 ? 99 : k; };
    const si = (s) => { const k = CFG.seasonOrder.indexOf(s); return k < 0 ? 99 : k; };
    return list.slice().sort((a, b) => {
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      const ka = KIND_ORDER.indexOf(a.kind), kb = KIND_ORDER.indexOf(b.kind);
      if (ka !== kb) return ka - kb;
      if ((a.kind === "線の空き" || a.kind === "事務所の空き") && b.distance_m !== a.distance_m) return (b.distance_m || 0) - (a.distance_m || 0);
      if (ci(a.course) !== ci(b.course)) return ci(a.course) - ci(b.course);
      if (si(a.season) !== si(b.season)) return si(a.season) - si(b.season);
      const sa = a.lines.length ? a.lines[0].src : 0, sb = b.lines.length ? b.lines[0].src : 0;
      return sa - sb;
    });
  }

  const API = { analyzeCourse, analyzeFacilities, sortIssues, hav, lineLength, classifyColor, speedOf };
  g.KawapatoAnalyze = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);

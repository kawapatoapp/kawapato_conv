/* kawapato_conv 図面（DXF）からコースを組み立てる部分（画面に依存しない）
 * 入力：dxf.js で取り出した図形 → 出力：走る順に並べた GeoJSON の features、meta、お知らせ */
(function (g) {
  "use strict";

  const CFG = g.KAWAPATO_CONFIG || (typeof require !== "undefined" ? require("./config.js") : null);
  const DX = CFG.dxf;
  const ROUTE_RE = new RegExp(DX.routeLayer);
  const ARROW_RE = new RegExp(DX.arrowLayer);
  const RAD = Math.PI / 180;

  // ---------- 平面直角座標系 ⇔ 緯度経度（国土地理院の計算式、GRS80） ----------
  const PROJ = (function () {
    const a = 6378137.0, F = 298.257222101;
    const n = 1 / (2 * F - 1);
    const n2 = n * n, n3 = n2 * n, n4 = n3 * n, n5 = n4 * n, n6 = n5 * n;
    const m0 = DX.zone.m0;
    const phi0 = DX.zone.lat0 * RAD, lam0 = DX.zone.lon0 * RAD;
    const A = [
      1 + n2 / 4 + n4 / 64,
      -1.5 * (n - n3 / 8 - n5 / 64),
      (15 / 16) * (n2 - n4 / 4),
      -(35 / 48) * (n3 - (5 / 16) * n5),
      (315 / 512) * n4,
      -(693 / 1280) * n5
    ];
    const al = [0,
      n / 2 - (2 / 3) * n2 + (5 / 16) * n3 + (41 / 180) * n4 - (127 / 288) * n5,
      (13 / 48) * n2 - (3 / 5) * n3 + (557 / 1440) * n4 + (281 / 630) * n5,
      (61 / 240) * n3 - (103 / 140) * n4 + (15061 / 26880) * n5,
      (49561 / 161280) * n4 - (179 / 168) * n5,
      (34729 / 80640) * n5];
    const be = [0,
      n / 2 - (2 / 3) * n2 + (37 / 96) * n3 - (1 / 360) * n4 - (81 / 512) * n5,
      (1 / 48) * n2 + (1 / 15) * n3 - (437 / 1440) * n4 + (46 / 105) * n5,
      (17 / 480) * n3 - (37 / 840) * n4 - (209 / 4480) * n5,
      (4397 / 161280) * n4 - (11 / 504) * n5,
      (4583 / 161280) * n5];
    const de = [0,
      2 * n - (2 / 3) * n2 - 2 * n3 + (116 / 45) * n4 + (26 / 45) * n5 - (2854 / 675) * n6,
      (7 / 3) * n2 - (8 / 5) * n3 - (227 / 45) * n4 + (2704 / 315) * n5 + (2323 / 945) * n6,
      (56 / 15) * n3 - (136 / 35) * n4 - (1262 / 105) * n5 + (73814 / 2835) * n6,
      (4279 / 630) * n4 - (332 / 35) * n5 - (399572 / 14175) * n6,
      (4174 / 315) * n5 - (144838 / 6237) * n6,
      (601676 / 22275) * n6];
    const Abar = (m0 * a) / (1 + n) * A[0];
    let s = A[0] * phi0;
    for (let j = 1; j <= 5; j++) s += A[j] * Math.sin(2 * j * phi0);
    const S0 = (m0 * a) / (1 + n) * s;
    const k = (2 * Math.sqrt(n)) / (1 + n);

    // 図面の座標 [東, 北] → [経度, 緯度]
    function toLonLat(E, N) {
      const xi = (N + S0) / Abar, eta = E / Abar;
      let xi2 = xi, eta2 = eta;
      for (let j = 1; j <= 5; j++) {
        xi2 -= be[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
        eta2 -= be[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
      }
      const chi = Math.asin(Math.sin(xi2) / Math.cosh(eta2));
      let phi = chi;
      for (let j = 1; j <= 6; j++) phi += de[j] * Math.sin(2 * j * chi);
      const lam = lam0 + Math.atan(Math.sinh(eta2) / Math.cos(xi2));
      return [lam / RAD, phi / RAD];
    }
    // [経度, 緯度] → 図面の座標 [東, 北]
    function toXY(lon, lat) {
      const phi = lat * RAD, lam = lon * RAD;
      const sp = Math.sin(phi);
      const t = Math.sinh(Math.atanh(sp) - k * Math.atanh(k * sp));
      const tb = Math.sqrt(1 + t * t);
      const lc = Math.cos(lam - lam0), ls = Math.sin(lam - lam0);
      const xi = Math.atan(t / lc), eta = Math.atanh(ls / tb);
      let x = xi, y = eta;
      for (let j = 1; j <= 5; j++) {
        x += al[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
        y += al[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
      }
      return [Abar * y, Abar * x - S0];
    }
    return { toLonLat, toXY };
  })();

  // ---------- 小道具 ----------
  const R_EARTH = 6371008.8;
  function hav(a, b) {
    const dLat = (b[1] - a[1]) * RAD, dLon = (b[0] - a[0]) * RAD;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  function plen(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]); return s; }
  function median(arr) { const s = arr.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; }
  function r7(v) { return Math.round(v * 1e7) / 1e7; }
  function round1(v) { return Math.round(v * 10) / 10; }
  function latlonText(ll) { return `${ll[1].toFixed(6)}, ${ll[0].toFixed(6)}`; }
  function speedOf(id, course, season) {
    const o = CFG.speedOverrides[`${course}_${season}`];
    return o && o[id] ? o[id] : CFG.classes[id - 1].speed;
  }
  function applyTf(tf, p) {
    const [ar, ai] = tf.a, [br, bi] = tf.b;
    return [ar * p[0] - ai * p[1] + br, ai * p[0] + ar * p[1] + bi];
  }

  function classOfLayer(name) {
    const m = (name || "").match(ROUTE_RE);
    if (!m) return null;
    const id = parseInt(m[1], 10);
    return id >= 1 && id <= 5 ? id : null;
  }
  // dxf.js に渡す：取り出すレイヤー
  function keepLayer(name) { return ROUTE_RE.test(name) || ARROW_RE.test(name); }

  // ファイル名からコースと季節（a_s → A夏、b_w → B冬）
  function courseFromFileName(fileName) {
    const base = (fileName || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
    const m = base.match(/^([a-dA-D])[_\-]?([swSW])/);
    if (!m) return null;
    const course = m[1].toUpperCase();
    const season = m[2].toLowerCase() === "s" ? "summer" : "winter";
    return { course, season, key: `${course}_${season}`, label: `${course}コース${CFG.seasonJa[season]}` };
  }

  // ---------- 矢印（進む向き）の取り出し ----------
  // V字（3点の折れ線。真ん中の点が矢じりの先）から向きを求める
  function vArrow(p0, p1, p2) {
    const a = dist(p0, p1), b = dist(p2, p1);
    if (a <= 0 || b <= 0) return null;
    const ratio = a / b;
    if (ratio < 0.6 || ratio > 1.6) return null;
    const ux = (p0[0] - p1[0]) / a, uy = (p0[1] - p1[1]) / a, vx = (p2[0] - p1[0]) / b, vy = (p2[1] - p1[1]) / b;
    const cosAng = ux * vx + uy * vy;
    if (cosAng < Math.cos(120 * RAD)) return null; // 開きすぎは矢じりではない
    const mx = (p0[0] + p2[0]) / 2, my = (p0[1] + p2[1]) / 2;
    const dx = p1[0] - mx, dy = p1[1] - my, L = Math.hypot(dx, dy);
    if (L <= 0) return null;
    return { at: p1, dir: [dx / L, dy / L] };
  }

  function collectArrows(parsed, tf) {
    const out = [];
    const T = (p) => (tf ? applyTf(tf, p) : p);
    parsed.entities.forEach((e) => {
      if (!ARROW_RE.test(e.layer)) return;
      if ((e.type === "LWPOLYLINE" || e.type === "POLYLINE") && e.pts.length === 3) {
        const v = vArrow(T(e.pts[0]), T(e.pts[1]), T(e.pts[2]));
        if (v) out.push(v);
      } else if (e.type === "INSERT" && e.name && parsed.blocks.has(e.name) && e.x != null && e.y != null) {
        const blk = parsed.blocks.get(e.name);
        const sx = e.sx == null ? 1 : e.sx, sy = e.sy == null ? sx : e.sy;
        const rot = (e.rot || 0) * RAD, c = Math.cos(rot), s = Math.sin(rot);
        const place = (p) => {
          const lx = (p[0] - blk.base[0]) * sx, ly = (p[1] - blk.base[1]) * sy;
          return T([e.x + c * lx - s * ly, e.y + s * lx + c * ly]);
        };
        blk.items.forEach((it) => {
          if (it.type === "LWPOLYLINE" && it.pts.length === 3) {
            const v = vArrow(place(it.pts[0]), place(it.pts[1]), place(it.pts[2]));
            if (v) out.push(v);
          }
        });
      }
    });
    return out;
  }

  // ---------- 線分の近さを調べる格子 ----------
  function makeSegIndex(orderedPts, cell) {
    // orderedPts: 走る順の点列（各線ごと）。s は始点からの距離
    const segs = [];
    let s = 0;
    orderedPts.forEach((pts, li) => {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], L = dist(a, b);
        segs.push({ a, b, L, s0: s, li });
        s += L;
      }
    });
    const grid = new Map();
    const gk = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    segs.forEach((sg, idx) => {
      const x0 = Math.floor(Math.min(sg.a[0], sg.b[0]) / cell), x1 = Math.floor(Math.max(sg.a[0], sg.b[0]) / cell);
      const y0 = Math.floor(Math.min(sg.a[1], sg.b[1]) / cell), y1 = Math.floor(Math.max(sg.a[1], sg.b[1]) / cell);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(idx);
      }
    });
    function nearest(p, maxD) {
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
      const r = Math.ceil(maxD / cell);
      let best = null;
      for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) {
        const list = grid.get(`${x},${y}`);
        if (!list) continue;
        list.forEach((idx) => {
          const sg = segs[idx];
          const dx = sg.b[0] - sg.a[0], dy = sg.b[1] - sg.a[1];
          const L2 = dx * dx + dy * dy;
          let t = L2 === 0 ? 0 : ((p[0] - sg.a[0]) * dx + (p[1] - sg.a[1]) * dy) / L2;
          t = Math.max(0, Math.min(1, t));
          const d = Math.hypot(p[0] - sg.a[0] - t * dx, p[1] - sg.a[1] - t * dy);
          if (d <= maxD && (!best || d < best.d)) best = { d, seg: sg, s: sg.s0 + t * sg.L };
        });
      }
      return best;
    }
    return { segs, nearest, total: s };
  }

  // ---------- 1ファイル（1コース・1季節）の組み立て ----------
  // input: { course, season, fileName, kmzFeatures? }（kmzFeatures は KMZ から作った同じコースの線。向きの予備判定に使う）
  function buildCourse(parsed, input) {
    const { course, season } = input;
    const key = `${course}_${season}`;
    const label = `${course}コース${CFG.seasonJa[season] || ""}`;
    const notices = []; // { level: "info"|"warning"|"error", text }
    const issues = [];
    const fail = (msg) => ({ ok: false, key, course, season, label, error: msg, notices });

    // 1) コースの線を集める
    let lines = [];
    let ignoredLineEntities = 0;
    parsed.entities.forEach((e) => {
      const cls = classOfLayer(e.layer);
      if (!cls) return;
      if (e.type === "LWPOLYLINE" || e.type === "POLYLINE") lines.push({ src: lines.length + 1, cls, layer: e.layer, pts: e.pts });
      else if (e.type === "LINE") ignoredLineEntities++;
    });
    if (lines.length === 0) return fail("コースの線（01_巡視〜05_徒歩巡視のレイヤー）が見つからない");
    const sourceCount = lines.length;

    // 2) 座標の確認（地図の座標になっていなければ、configの変換式を使う）
    const officeXY = PROJ.toXY(CFG.office.lon, CFG.office.lat);
    const medDist = () => median(lines.map((l) => dist(l.pts[Math.floor(l.pts.length / 2)], officeXY)));
    let tf = null;
    if (medDist() > DX.offMapM) {
      tf = DX.transforms[key];
      if (!tf) return fail(`図面の座標が地図の座標（${DX.zone.name}）になっていない。configに変換式もない`);
      lines.forEach((l) => { l.pts = l.pts.map((p) => applyTf(tf, p)); });
      if (medDist() > DX.offMapM) return fail("configの変換式を使っても、図面の座標が地図の位置に合わない（図面が更新された可能性）");
      notices.push({ level: "info", text: "図面の座標が地図の座標ではないため、configの変換式で直した" });
    }

    // 3) 図面の凡例など、遠く離れた線は無視
    const legend = lines.filter((l) => Math.min(...l.pts.map((p) => dist(p, officeXY))) > DX.farM);
    lines = lines.filter((l) => !legend.includes(l));

    // 4) 線の端をつなぐ（端どうしが snapM 以内なら同じ点）
    const nodes = []; // { p, lines:[{li, end:0|1}] }
    const ngrid = new Map();
    const snap = DX.snapM;
    function nodeOf(p) {
      const cx = Math.round(p[0] / snap), cy = Math.round(p[1] / snap);
      for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
        const list = ngrid.get(`${x},${y}`);
        if (list) for (const id of list) if (dist(nodes[id].p, p) <= snap) return id;
      }
      const id = nodes.length;
      nodes.push({ p, lines: [] });
      const k = `${cx},${cy}`;
      if (!ngrid.has(k)) ngrid.set(k, []);
      ngrid.get(k).push(id);
      return id;
    }
    lines.forEach((l, li) => {
      l.n0 = nodeOf(l.pts[0]);
      l.n1 = nodeOf(l.pts[l.pts.length - 1]);
      nodes[l.n0].lines.push({ li, end: 0 });
      nodes[l.n1].lines.push({ li, end: 1 });
    });

    // 5) つながりのまとまり。事務所にいちばん近い端を含むまとまりをコースとする
    const parent = nodes.map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    lines.forEach((l) => { parent[find(l.n0)] = find(l.n1); });
    let nearNode = 0;
    nodes.forEach((nd, i) => { if (dist(nd.p, officeXY) < dist(nodes[nearNode].p, officeXY)) nearNode = i; });
    const mainRoot = find(nearNode);
    const stray = lines.filter((l) => find(l.n0) !== mainRoot);
    const main = lines.filter((l) => find(l.n0) === mainRoot);
    if (stray.length > 0) {
      const byCls = {};
      stray.forEach((l) => { byCls[l.cls] = (byCls[l.cls] || 0) + plen(l.pts); });
      const parts = Object.keys(byCls).sort().map((c) => `${CFG.classes[c - 1].mark}${(byCls[c] / 1000).toFixed(1)}km`);
      const totalKm = stray.reduce((s, l) => s + plen(l.pts), 0) / 1000;
      const text = `事務所のコースとつながっていない線を${stray.length}本（${parts.join("・")}、合計${totalKm.toFixed(1)}km）外した`;
      notices.push({ level: "warning", text });
      issues.push({
        level: "warning", severity: null, kind: "除外(つながっていない線)", course, season,
        lines: stray.map((l) => ({ src: l.src, name: String(l.src) })),
        message: text, distance_m: Math.round(totalKm * 1000),
        location: latlonText(PROJ.toLonLat(...stray[0].pts[0])), action: "除外"
      });
    }

    // 6) 1本道（または輪）になっているか
    const deg = new Map();
    main.forEach((l) => { deg.set(l.n0, (deg.get(l.n0) || 0) + 1); deg.set(l.n1, (deg.get(l.n1) || 0) + 1); });
    const branch = Array.from(deg.entries()).filter(([, d]) => d > 2);
    if (branch.length > 0) {
      const ll = PROJ.toLonLat(...nodes[branch[0][0]].p);
      return fail(`分かれ道がある（${branch.length}か所。1か所目：${latlonText(ll)}）。1本道になっていない`);
    }
    const ends = Array.from(deg.entries()).filter(([, d]) => d === 1).map(([id]) => id);
    let startNode;
    let shape;
    if (ends.length === 2) {
      shape = "path";
      const d0 = dist(nodes[ends[0]].p, officeXY), d1 = dist(nodes[ends[1]].p, officeXY);
      const far = Math.max(d0, d1);
      if (far > DX.officeMaxM) {
        const fe = d0 > d1 ? ends[0] : ends[1];
        return fail(`コースの端が事務所から${Math.round(far)}m離れている（${latlonText(PROJ.toLonLat(...nodes[fe].p))}）。事務所から出て事務所に戻る形になっていない`);
      }
      startNode = d0 <= d1 ? ends[0] : ends[1];
    } else if (ends.length === 0) {
      shape = "loop";
      let best = null;
      deg.forEach((_, id) => { const d = dist(nodes[id].p, officeXY); if (!best || d < best.d) best = { id, d }; });
      if (best.d > DX.officeMaxM) return fail(`コース（輪の形）が事務所から${Math.round(best.d)}m離れている`);
      startNode = best.id;
    } else {
      return fail(`線の端が${ends.length}か所ある。1本道になっていない`);
    }

    // 7) 端からたどって走る順に並べる
    const used = new Set();
    const ordered = []; // { l, rev }
    let cur = startNode;
    for (;;) {
      const nx = nodes[cur].lines.find((x) => !used.has(x.li) && find(lines[x.li].n0) === mainRoot);
      if (!nx) break;
      used.add(nx.li);
      const l = lines[nx.li];
      const rev = nx.end === 1; // 終点側から入ったら逆向き
      ordered.push({ l, rev });
      cur = rev ? l.n0 : l.n1;
    }
    if (ordered.length !== main.length) return fail(`線をたどりきれない（${main.length}本中${ordered.length}本）`);

    // 8) 向きの決定：矢印 → KMZの描いた順 → 決められない
    let ptsInOrder = ordered.map((o) => (o.rev ? o.l.pts.slice().reverse() : o.l.pts.slice()));
    let index = makeSegIndex(ptsInOrder, 200);
    const arrows = collectArrows(parsed, tf);
    let agree = 0, disagree = 0;
    arrows.forEach((ar) => {
      const nb = index.nearest(ar.at, DX.arrowNearM);
      if (!nb) return;
      const sg = nb.seg;
      const L = sg.L || 1;
      const c = (ar.dir[0] * (sg.b[0] - sg.a[0]) + ar.dir[1] * (sg.b[1] - sg.a[1])) / L;
      if (c > 0.5) agree++; else if (c < -0.5) disagree++;
    });
    let method = null;
    let flip = false;
    const votes = agree + disagree;
    if (votes >= DX.arrowMinVotes && Math.max(agree, disagree) / votes >= DX.arrowMinRatio) {
      method = "arrows";
      flip = disagree > agree;
    } else if (input.kmzFeatures && input.kmzFeatures.length) {
      // KMZの線を描いた順にたどり、DXFのコース上の位置が増えるか減るかを見る
      let plus = 0, minus = 0, prevS = null;
      input.kmzFeatures.forEach((f) => {
        const cs = f.geometry.coordinates;
        let acc = 0;
        for (let i = 0; i < cs.length; i++) {
          if (i > 0) acc += hav(cs[i - 1], cs[i]);
          if (i > 0 && i < cs.length - 1 && acc < 300) continue;
          acc = 0;
          const nb = index.nearest(PROJ.toXY(cs[i][0], cs[i][1]), 100);
          if (!nb) { prevS = null; continue; }
          if (prevS != null) {
            const d = nb.s - prevS;
            if (Math.abs(d) < 2000) { if (d > 0) plus += d; else minus -= d; }
          }
          prevS = nb.s;
        }
      });
      const tot = plus + minus;
      if (tot > 0 && Math.max(plus, minus) / tot >= DX.arrowMinRatio) {
        method = "kmz";
        flip = minus > plus;
      }
    }
    if (flip) {
      ordered.reverse();
      ordered.forEach((o) => { o.rev = !o.rev; });
      ptsInOrder = ordered.map((o) => (o.rev ? o.l.pts.slice().reverse() : o.l.pts.slice()));
    }
    if (method === "arrows") {
      notices.push({ level: "info", text: `進む向きは図面の矢印で決めた（矢印${votes}本中${Math.max(agree, disagree)}本が同じ向き）` });
    } else if (method === "kmz") {
      notices.push({ level: "warning", text: `図面の矢印で向きを決められなかったため（使えた矢印${votes}本）、KMZの描いた順に合わせた` });
    } else {
      notices.push({ level: "warning", text: `進む向きを決められなかった（使えた矢印${votes}本、同じコースのKMZなし）。向きが逆の可能性がある` });
      issues.push({ level: "warning", severity: null, kind: "向き(未確定)", course, season, lines: [], message: "進む向きを決められなかった", distance_m: null, location: null, action: "報告のみ" });
    }

    // 9) 出力
    const features = [];
    const kmByClass = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, unknown: 0 };
    let prevEnd = [CFG.office.lon, CFG.office.lat];
    let reversed = 0;
    ordered.forEach((o, i) => {
      const coords = ptsInOrder[i].map((p) => { const ll = PROJ.toLonLat(p[0], p[1]); return [r7(ll[0]), r7(ll[1])]; });
      let len = 0;
      for (let k = 1; k < coords.length; k++) len += hav(coords[k - 1], coords[k]);
      kmByClass[o.l.cls] += len / 1000;
      if (o.rev) reversed++;
      const cls = CFG.classes[o.l.cls - 1];
      features.push({
        type: "Feature",
        properties: {
          kind: "line",
          seq: i + 1,
          src: o.l.src,
          name: String(o.l.src),
          course: label,
          class: o.l.cls,
          speed_kmh: speedOf(o.l.cls, course, season),
          dir: o.rev ? "rev" : "fwd",
          gap_before_m: round1(hav(prevEnd, coords[0])),
          detour: null,
          leg: null,
          stroke: cls.color,
          "stroke-width": cls.width,
          "stroke-opacity": 1
        },
        geometry: { type: "LineString", coordinates: coords }
      });
      prevEnd = coords[coords.length - 1];
    });
    const endGap = hav(prevEnd, [CFG.office.lon, CFG.office.lat]);
    const hoursByClass = {};
    let totalHours = 0;
    for (let c = 1; c <= 5; c++) { const h = kmByClass[c] / speedOf(c, course, season); hoursByClass[c] = h; totalHours += h; }
    const green = ordered.filter((o) => o.l.cls === 5).length;
    const meta = {
      tool: "kawapato_conv",
      source: "dxf",
      source_file: input.fileName || "",
      course, season, label,
      office: { name: CFG.office.name, lat: CFG.office.lat, lon: CFG.office.lon },
      counts: {
        source_lines: sourceCount,
        run_lines: ordered.length - green,
        green_lines: green,
        excluded_lines: stray.length,
        legend_lines: legend.length,
        connectors: 0,
        auto_connected: 0,
        reversed,
        detour_pairs: 0
      },
      km_by_class: kmByClass,
      total_km: kmByClass[1] + kmByClass[2] + kmByClass[3] + kmByClass[4] + kmByClass[5],
      hours_by_class: hoursByClass,
      total_hours: totalHours,
      start_gap_m: round1(features.length ? features[0].properties.gap_before_m : 0),
      end_gap_m: round1(endGap),
      shape,
      direction: { method: method || "unknown", arrows_agree: flip ? disagree : agree, arrows_disagree: flip ? agree : disagree },
      transformed: !!tf
    };
    return { ok: true, key, course, season, label, features, issues, meta, notices };
  }

  const API = { buildCourse, keepLayer, courseFromFileName, classOfLayer, PROJ };
  g.KawapatoDxfCourse = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);

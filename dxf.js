/* kawapato_conv DXF読み込み部（画面に依存しない）
 * DXF（テキスト形式）を先頭から少しずつ読み、必要なレイヤーの図形とブロック定義だけを取り出す。
 * 数百MBのファイルでも、全体を一度に文字列にしないで処理する。 */
(function (g) {
  "use strict";

  // ---- 文字コードの判定（先頭部分のヘッダーを見る） ----
  // AC1021（AutoCAD 2007）以降は UTF-8。それより前は $DWGCODEPAGE に従う（ANSI_932 = Shift_JIS）。
  function detectEncoding(headBytes) {
    let s = "";
    const n = Math.min(headBytes.length, 65536);
    for (let i = 0; i < n; i++) s += String.fromCharCode(headBytes[i]);
    const ver = (s.match(/\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d{4})/) || [])[1] || "";
    const cp = (s.match(/\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*([A-Za-z0-9_]+)/) || [])[1] || "";
    const verNo = parseInt(ver.slice(2), 10) || 0;
    if (verNo >= 1021) return { encoding: "utf-8", version: ver, codepage: cp };
    if (/932/.test(cp)) return { encoding: "shift_jis", version: ver, codepage: cp };
    return { encoding: "shift_jis", version: ver, codepage: cp }; // 日本の図面を前提に既定は Shift_JIS
  }

  // ---- 本体 ----
  // source: File / Blob（stream() と size を持つもの）
  // opts.keepLayer(name) : 取り出すレイヤーなら true
  // opts.onProgress(ratio) : 進み具合（0〜1）
  async function parse(source, opts) {
    opts = opts || {};
    const keepLayer = opts.keepLayer || (() => true);
    const total = source.size || 0;
    const reader = source.stream().getReader();

    let decoder = null;
    let info = null;
    let readBytes = 0;
    let lastReport = 0;
    let rest = "";
    let pendingCode = null;

    // 状態
    let section = null;
    let expectSectionName = false;
    let ent = null;          // ENTITIES 内の作成中の図形
    let poly = null;         // POLYLINE（VERTEX を集める先）
    const entities = [];
    // BLOCKS
    const blocks = new Map(); // name -> { base:[x,y], items:[{type, pts}] }
    let blk = null;           // 作成中のブロック
    let bent = null;          // ブロック内の作成中の図形
    let inBlockHeader = false;

    function finishEntity() {
      if (!ent) return;
      const e = ent;
      ent = null;
      if (e.skip) return;
      if (e.type === "VERTEX") {
        if (poly && e.x != null && e.y != null) poly.pts.push([e.x, e.y]);
        return;
      }
      if (e.type === "SEQEND") {
        if (poly) {
          if (poly.closed && poly.pts.length > 2) poly.pts.push(poly.pts[0].slice());
          entities.push(poly);
        }
        poly = null;
        return;
      }
      if (e.type === "POLYLINE") {
        poly = { type: "POLYLINE", layer: e.layer, pts: [], closed: !!(e.flag & 1) };
        return;
      }
      if (e.type === "LWPOLYLINE") {
        if (e.closed && e.pts.length > 2) e.pts.push(e.pts[0].slice());
      }
      delete e.skip;
      entities.push(e);
    }

    function finishBlockEntity() {
      if (!bent || !blk) { bent = null; return; }
      const e = bent;
      bent = null;
      if (blk.items.length >= 40) return; // 地図記号などの大きなブロックは先頭だけで十分
      if (e.type === "LWPOLYLINE" && e.pts.length >= 2 && e.pts.length <= 6) blk.items.push({ type: "LWPOLYLINE", pts: e.pts });
      else if (e.type === "LINE" && e.p2) blk.items.push({ type: "LINE", pts: [[e.x, e.y], e.p2] });
    }

    function onPair(code, value) {
      // セクションの切り替え
      if (code === 0) {
        if (value === "SECTION") { finishEntity(); expectSectionName = true; return; }
        if (value === "ENDSEC") { finishEntity(); finishBlockEntity(); section = null; return; }
      }
      if (expectSectionName && code === 2) { section = value; expectSectionName = false; return; }

      if (section === "ENTITIES") {
        if (code === 0) {
          finishEntity();
          ent = { type: value, layer: "", pts: [] };
          return;
        }
        if (!ent || ent.skip) return;
        switch (code) {
          case 8:
            ent.layer = value;
            // POLYLINE の VERTEX/SEQEND は、POLYLINE 側で判定済み
            if (ent.type !== "VERTEX" && ent.type !== "SEQEND" && !keepLayer(value)) ent.skip = true;
            if ((ent.type === "VERTEX" || ent.type === "SEQEND") && !poly) ent.skip = true;
            break;
          case 10: {
            const v = parseFloat(value);
            if (ent.type === "LWPOLYLINE") ent.pts.push([v, null]);
            else ent.x = v;
            break;
          }
          case 20: {
            const v = parseFloat(value);
            if (ent.type === "LWPOLYLINE") { const p = ent.pts[ent.pts.length - 1]; if (p && p[1] == null) p[1] = v; }
            else ent.y = v;
            break;
          }
          case 11: ent.p2 = [parseFloat(value), null]; break;
          case 21: if (ent.p2) ent.p2[1] = parseFloat(value); break;
          case 2: ent.name = value; break;
          case 1: ent.text = (ent.text || "") + value; break;
          case 3: ent.text = (ent.text || "") + value; break;
          case 41: ent.sx = parseFloat(value); break;
          case 42: ent.sy = parseFloat(value); break;
          case 50: ent.rot = parseFloat(value); break;
          case 70: ent.flag = parseInt(value, 10) || 0; if (ent.type === "LWPOLYLINE") ent.closed = !!(ent.flag & 1); break;
          default: break;
        }
        return;
      }

      if (section === "BLOCKS") {
        if (code === 0) {
          finishBlockEntity();
          if (value === "BLOCK") { blk = { name: null, base: [0, 0], items: [] }; inBlockHeader = true; return; }
          if (value === "ENDBLK") { if (blk && blk.name) blocks.set(blk.name, blk); blk = null; inBlockHeader = false; return; }
          inBlockHeader = false;
          if (blk && (value === "LWPOLYLINE" || value === "LINE")) bent = { type: value, pts: [] };
          return;
        }
        if (inBlockHeader && blk) {
          if (code === 2) blk.name = value;
          else if (code === 10) blk.base[0] = parseFloat(value);
          else if (code === 20) blk.base[1] = parseFloat(value);
          return;
        }
        if (!bent) return;
        if (code === 10) {
          const v = parseFloat(value);
          if (bent.type === "LWPOLYLINE") bent.pts.push([v, null]); else bent.x = v;
        } else if (code === 20) {
          const v = parseFloat(value);
          if (bent.type === "LWPOLYLINE") { const p = bent.pts[bent.pts.length - 1]; if (p && p[1] == null) p[1] = v; }
          else bent.y = v;
        } else if (code === 11) bent.p2 = [parseFloat(value), null];
        else if (code === 21 && bent.p2) bent.p2[1] = parseFloat(value);
      }
    }

    function onLines(lines) {
      for (let i = 0; i < lines.length; i++) {
        let s = lines[i];
        if (s.length && s.charCodeAt(s.length - 1) === 13) s = s.slice(0, -1);
        if (pendingCode === null) {
          pendingCode = parseInt(s, 10);
          if (isNaN(pendingCode)) pendingCode = -999;
        } else {
          const c = pendingCode;
          pendingCode = null;
          onPair(c, s);
        }
      }
    }

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!decoder) {
        info = detectEncoding(value);
        decoder = new TextDecoder(info.encoding);
      }
      readBytes += value.length;
      const text = rest + decoder.decode(value, { stream: true });
      const lines = text.split("\n");
      rest = lines.pop();
      onLines(lines);
      if (opts.onProgress && total > 0 && readBytes - lastReport > total / 50) {
        lastReport = readBytes;
        opts.onProgress(readBytes / total);
        await new Promise((r) => setTimeout(r, 0)); // 画面の更新を挟む
      }
    }
    if (decoder) {
      const tail = rest + decoder.decode();
      if (tail) onLines(tail.split("\n"));
    }
    finishEntity();
    if (opts.onProgress) opts.onProgress(1);

    // 座標の欠けた図形を落とす
    const clean = entities.filter((e) => {
      if (e.type === "LWPOLYLINE" || e.type === "POLYLINE") {
        e.pts = e.pts.filter((p) => p[1] != null && isFinite(p[0]) && isFinite(p[1]));
        return e.pts.length >= 2;
      }
      return true;
    });
    return { info: info || {}, entities: clean, blocks };
  }

  const API = { parse, detectEncoding };
  g.KawapatoDxf = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);

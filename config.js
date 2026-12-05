/* kawapato-conv 設定（基準色・公式値・しきい値）
 * 判定ルールや公式の数字を変えるときは、このファイルだけを直します。 */
(function (g) {
  "use strict";

  const CONFIG = {
    // 起点・終点（岩見沢河川事務所）
    office: { name: "岩見沢河川事務所", lon: 141.777427, lat: 43.204495 },

    // 基準色の表（id は区分番号）。speed は km/h。
    classes: [
      { id: 1, mark: "①", kind: "巡視区間", speed: 10, colorName: "赤", color: "#ff0000", width: 5 },
      { id: 2, mark: "②", kind: "巡視区間", speed: 20, colorName: "黄", color: "#c8c800", width: 5 },
      { id: 3, mark: "③", kind: "移動区間", speed: 30, colorName: "青", color: "#0000ff", width: 5 },
      { id: 4, mark: "④", kind: "移動区間", speed: 40, colorName: "紫", color: "#aa0075", width: 5 },
      { id: 5, mark: "⑤", kind: "徒歩巡視区間", speed: 2, colorName: "緑", color: "#00ff00", width: 10 }
    ],

    // コース・季節ごとに速度が異なるもの（キーは「コース_季節」）
    speedOverrides: {
      B_summer: { 4: 50 }
    },

    // 判定のしきい値
    thresholds: {
      hueTolerance: 15,      // 色相の差（度）：この範囲内は「揺れ」として吸収
      hueTie: 2,             // 最寄り2区分の色相差の違いがこれ未満なら判別不能（error）
      minChroma: 16,         // 色の濃さ（max-min、0〜255）がこれ未満は「色合いがない」（error）
      autoGapM: 50,          // この距離まで：自動でつなぐ（info）
      checkGapM: 300,        // この距離まで：仮つなぎして要確認。超えると重大
      junctionM: 50,         // 分かれ道：端の集まりとみなす距離
      junctionMinEnds: 3,    // 分かれ道：端の数がこれ以上
      detourNearM: 10,       // 往復・重なり判定：この距離以内を「重なる」とみなす
      detourRatio: 0.8,      // 往復・重なり判定：互いの点のこの割合以上
      greenOverlapM: 2,      // 緑と走行線の重なり判定（二重計上の疑い）：この距離以内を「重なる」とみなす
      deadEndM: 300          // 行ったっきり判定：端のこの距離以内に続く線がない
    },

    // 公式の距離（km：①②③④⑤）と所要時間（h）
    // 公式の「燃料費対象時間」は、所要時間から⑤の時間を引いた値。
    official: {
      A_summer: { km: [46.10, 12.26, 21.93, 26.63, 0.00], hours: 6.6 },
      A_winter: { km: [0.00, 13.59, 31.64, 48.14, 3.16], hours: 4.5 },
      B_summer: { km: [52.08, 5.08, 9.20, 54.94, 0.00], hours: 6.9 },
      B_winter: { km: [0.00, 29.76, 11.32, 68.96, 2.47], hours: 4.8 },
      C_summer: { km: [57.25, 9.20, 6.18, 24.70, 0.00], hours: 7.0 },
      C_winter: { km: [0.00, 21.02, 23.61, 27.57, 4.13], hours: 4.6 },
      D_summer: { km: [35.21, 6.38, 3.17, 28.82, 0.00], hours: 4.7, reference: "旧版の距離表（現在は「遊水地」の巡視が加わっている）のため参考値" },
      D_winter: { km: [0.00, 33.47, 17.98, 37.25, 0.33], hours: 3.4 }
    },

    // 図面（DXF）からコースを作るときの設定
    dxf: {
      // 図面の座標系：平面直角座標系 XII系（北海道中央部）。DXFの X=東向き、Y=北向き（メートル）
      zone: { name: "平面直角座標系XII系", lat0: 44.0, lon0: 142.25, m0: 0.9999 },
      // コースの線のレイヤー名（「01_巡視」〜「05_徒歩巡視」。数字が区分番号）
      routeLayer: "(\\d{1,2})_(巡視|移動|徒歩巡視)",
      // 進む向きの矢印のレイヤー名
      arrowLayer: "矢印",
      snapM: 1.0,          // 線の端どうしをつながっているとみなす距離
      officeMaxM: 500,     // コースの端（輪の場合は通過点）が、事務所からこの距離以内にあること
      farM: 50000,         // 事務所からこれより遠い線は、図面の凡例などとして無視する
      offMapM: 50000,      // コースの線の中央値がこれより遠いと「地図の座標ではない」とみなす
      arrowNearM: 80,      // 矢印から線までの距離がこれ以内なら、その線の矢印とみなす
      arrowMinVotes: 3,    // 向きを決めるのに必要な矢印の数
      arrowMinRatio: 0.7,  // 向きを決めるのに必要な、多い側の割合
      // 地図の座標になっていない図面の変換式（キーは「コース_季節」）
      // 変換後の座標 = a × 図面の座標 + b（複素数の計算。縮尺・回転・平行移動をまとめたもの）
      transforms: {
        D_winter: {
          a: [0.0010549354428980185, 0.0038583818158934393],
          b: [-47555.041148893084, -92063.64951348478],
          note: "D冬の図面は縮尺1/250・約75°回転。D夏と共通の距離標105か所で求めた（誤差0m）"
        }
      }
    },

    // 表示用
    courseOrder: ["A", "B", "C", "D"],
    seasonOrder: ["summer", "winter"],
    seasonJa: { summer: "夏", winter: "冬" }
  };

  g.KAWAPATO_CONFIG = CONFIG;
  if (typeof module !== "undefined" && module.exports) module.exports = CONFIG;
})(typeof window !== "undefined" ? window : globalThis);

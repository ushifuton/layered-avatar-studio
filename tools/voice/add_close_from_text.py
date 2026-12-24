#!/usr/bin/env python3
"""セリフ文字と母音タイムラインを対応付けし、閉唇子音（ま・ば・ぱ行）の
頭に close 印を付ける。analyze_vowels.py の出力 JSON を読み、`close` を
文字合わせ版で置き換えて書き出す。

音量の谷方式では ま行（鼻音で音が続く）・ば行（有声）を原理的に拾えない
（2026-12-22 CC run 49 実測）ため、既知のセリフがある生成音声では
文字から印を作る。方式:
  1. 母音重み w から核イベント（母音が立ち上がる点）を抽出
  2. 台本と音声を文（。）単位に分け、文ごとに「モーラはほぼ等間隔」という
     時間 prior つき DP で母音モーラ列とイベント列を対応付け
  3. 閉唇モーラは、対応した核の立ち上がりの直前（b/p 80ms、m 60ms）に印。
     対応が付かなかった閉唇モーラは前後の対応点からモーラ数で按分する。

使い方:
  add_close_from_text.py --vowels in.vowels.json --text "まほうつかい…" --out out.vowels.json
  --text は読み（かな）。漢字は読みに直して渡すこと。
"""
import argparse
import json

KANA = {}
def _add(row, cons, vowels="aiueo"):
    for ch, v in zip(row, vowels):
        KANA[ch] = (cons, v)
_add("あいうえお", "")
_add("かきくけこ", "k"); _add("がぎぐげご", "g")
_add("さしすせそ", "s"); _add("ざじずぜぞ", "z")
_add("たちつてと", "t"); _add("だぢづでど", "d")
_add("なにぬねの", "n")
_add("はひふへほ", "h"); _add("ばびぶべぼ", "b"); _add("ぱぴぷぺぽ", "p")
_add("まみむめも", "m")
_add("やゆよ", "y", "auo")
_add("らりるれろ", "r")
_add("わを", "w", "ao")
KANA["ん"] = ("N", None)
KANA["っ"] = ("Q", None)
KANA["ッ"] = ("Q", None)
KANA["ー"] = ("-", None)
SMALL = {"ゃ": "a", "ゅ": "u", "ょ": "o", "ャ": "a", "ュ": "u", "ョ": "o"}
BILABIAL = {"m", "b", "p"}
VOWELS = "aiueo"


def parse_sentences(text):
    """読み文字列 -> 文ごとのモーラ列 [[(子音, 母音), ...], ...]"""
    sentences, cur = [], []
    def flush():
        nonlocal cur
        out = []
        for cons, v in cur:
            if cons == "-":
                out.append(("", out[-1][1] if out and out[-1][1] else "a"))
            else:
                out.append((cons, v))
        if out:
            sentences.append(out)
        cur = []
    for raw in text:
        ch = raw
        if ch == "。":
            flush()
            continue
        if ch in SMALL:
            if cur and cur[-1][1] is not None:
                cur[-1] = (cur[-1][0], SMALL[ch])
            continue
        if ch in "、・「」『』（）() 　":
            continue
        if "ァ" <= ch <= "ヶ":
            ch = chr(ord(ch) - 0x60)
        if ch in KANA:
            cur.append(KANA[ch])
    flush()
    return sentences


def nucleus_events(w, vol, rate):
    """(開始フレーム, 母音) の核イベント列"""
    n = len(vol)
    events = []
    for vi, v in enumerate(VOWELS):
        f = 0
        while f < n:
            if vol[f] >= 0.2 and w[f][vi] >= 0.5 and max(w[f]) == w[f][vi]:
                start = f
                peak = w[f][vi]
                while f < n and vol[f] > 0.1 and w[f][vi] >= 0.42:
                    peak = max(peak, w[f][vi])
                    f += 1
                if peak >= 0.5:
                    events.append([start, v])
            else:
                f += 1
    events.sort()
    merged = []
    last_of = {}
    for ev in events:
        prev = last_of.get(ev[1])
        if prev is not None:
            gap = ev[0] - prev[0]
            vi = VOWELS.index(ev[1])
            # 同母音が 0.28s 以内に再び立ち上がり、その間も重みが 0.25 を
            # 切らないなら、子音の谷で割れた同一の核とみなして繋ぐ
            if gap < rate * 0.09 or (
                    gap <= rate * 0.28
                    and all(w[f][vi] >= 0.25 for f in range(prev[0], ev[0]))):
                continue
        merged.append(ev)
        last_of[ev[1]] = ev
    # 核同士は最低でも約50ms 離れる。前の核の直後に立つイベントは
    # 鼻音部などを別母音と誤読したものなので落とす
    out = []
    for ev in merged:
        if out and (ev[0] - out[-1][0]) < rate * 0.05:
            continue
        out.append(ev)
    return out


def split_event_groups(events, vol, rate):
    """イベント列を発話のまとまりで分ける。区切りは vol の無音区間
    （0.05 未満が 0.3s 以上）で判定する（イベント間隔では判定しない）。"""
    n = len(vol)
    regions = []
    f = 0
    while f < n:
        if vol[f] >= 0.05:
            start = f
            gap = 0
            while f < n:
                if vol[f] >= 0.05:
                    gap = 0
                else:
                    gap += 1
                    if gap >= rate * 0.6:
                        break
                f += 1
            regions.append((start, f - gap))
        else:
            f += 1
    groups = []
    for ev in events:
        for gi, (s, e) in enumerate(regions):
            if s - rate * 0.1 <= ev[0] <= e + rate * 0.1:
                while len(groups) <= gi:
                    groups.append([])
                groups[gi].append(ev)
                break
    return [g for g in groups if g], regions


def align_segment(script_vowels, events, rate, vol=None,
                  expected_override=None, sigma=None):
    """文内の母音モーラ列 [(全体モーラ番号, 母音)] とイベント列の DP 対応付け。
    時間 prior: モーラは「発話時間（無音を除いた時間）」でほぼ等間隔。
    expected_override があればそれを期待位置に使う（2パス目の局所レート）。
    戻り値: モーラ番号 -> 開始フレーム"""
    S, E = len(script_vowels), len(events)
    if S == 0 or E == 0:
        return {}
    if expected_override is not None:
        exp = expected_override
        sig = sigma if sigma is not None else rate * 0.12
    elif vol is not None:
        # 発話時間（vol >= 0.05 のフレーム数）で等分した期待位置
        st = []
        acc = 0
        for vo in vol:
            if vo >= 0.05:
                acc += 1
            st.append(acc)
        total = max(acc, 1)
        per_speech = total / S
        exp = []
        for i in range(S):
            target = (i + 0.5) * per_speech
            f = next((k for k, s in enumerate(st) if s >= target), len(vol) - 1)
            exp.append(f)
        sig = sigma if sigma is not None else max(per_speech * 1.2, rate * 0.08)
    else:
        t0 = events[0][0] - 0.08 * rate
        t1 = events[-1][0] + 0.15 * rate
        per = max(t1 - t0, rate * 0.1) / S
        exp = [t0 + (i + 0.5) * per for i in range(S)]
        sig = sigma if sigma is not None else per * 1.2
    def expected(i):
        return exp[i]
    SKIP, MISMATCH = 2.6, 3.0
    INF = float("inf")
    dp = [[INF] * (E + 1) for _ in range(S + 1)]
    bp = [[None] * (E + 1) for _ in range(S + 1)]
    dp[0][0] = 0.0
    for i in range(S + 1):
        for j in range(E + 1):
            if dp[i][j] == INF:
                continue
            if i < S and j < E:
                dev = (events[j][0] - expected(i)) / sig
                cost = (0.0 if script_vowels[i][1] == events[j][1] else MISMATCH) \
                    + 1.2 * min(dev * dev, 9.0)
                if dp[i][j] + cost < dp[i + 1][j + 1]:
                    dp[i + 1][j + 1] = dp[i][j] + cost; bp[i + 1][j + 1] = ("m", i, j)
            if i < S and dp[i][j] + SKIP < dp[i + 1][j]:
                dp[i + 1][j] = dp[i][j] + SKIP; bp[i + 1][j] = ("s", i, j)
            if j < E and dp[i][j] + SKIP < dp[i][j + 1]:
                dp[i][j + 1] = dp[i][j] + SKIP; bp[i][j + 1] = ("e", i, j)
    matched = {}
    i, j = S, E
    while (i, j) != (0, 0) and bp[i][j] is not None:
        kind, pi, pj = bp[i][j]
        if kind == "m":
            matched[script_vowels[pi][0]] = events[pj][0]
        i, j = pi, pj
    return matched


def hf_ratio_energy(wav_path, rate=100):
    """WAV から 10ms ごとの「高域比（600-4000Hz / 80-4000Hz）」と
    エネルギー（最大値で正規化）を返す。唇が閉じている区間は
    高域が大きく落ちる（鼻音の低い声だけが残る／破裂前の無音）。"""
    import numpy as np
    import soundfile as sf
    x, sr = sf.read(wav_path, dtype="float32")
    if x.ndim > 1:
        x = x[:, 0]
    if sr != 8000:
        try:
            from math import gcd
            from scipy.signal import resample_poly
            g = gcd(sr, 8000)
            x = resample_poly(x, 8000 // g, sr // g).astype(np.float32)
            sr = 8000
        except Exception:
            pass
    hop = sr // rate
    nfft = 256
    win = np.hanning(nfft).astype(np.float32)
    freqs = np.fft.rfftfreq(nfft, 1 / sr)
    tot_m = (freqs >= 80) & (freqs <= 4000)
    hf_m = (freqs >= 600) & (freqs <= 4000)
    n = len(x) // hop
    ratio = np.ones(n)
    energy = np.zeros(n)
    for i in range(n):
        seg = x[i * hop:i * hop + nfft]
        if len(seg) < nfft:
            seg = np.pad(seg, (0, nfft - len(seg)))
        S = np.abs(np.fft.rfft(seg * win)) ** 2
        t = S[tot_m].sum()
        energy[i] = t
        if t > 0:
            ratio[i] = S[hf_m].sum() / t
    if energy.max() > 0:
        energy = energy / energy.max()
    return ratio, energy


def snap_marks(wav_path, marks, rate=100):
    """文字合わせで置いた印 (開始f, 終了f) を、高域が落ちる区間へ寄せる。
    印の前後 150ms を探し、最も近い「高域比 < 0.15 かつ無音でない」区間を
    採用する。区間が長い（丸い母音なども高域が低い）場合は、その中で
    エネルギーが最も低い 90ms を採る。"""
    import numpy as np
    ratio, energy = hf_ratio_energy(wav_path, rate)
    n = len(ratio)
    closed = (ratio < 0.15) & (energy > 0.005)
    out = []
    for a, b in marks:
        lo = max(0, a - int(0.15 * rate))
        hi = min(n, b + int(0.15 * rate))
        runs = []
        f = lo
        while f < hi:
            if closed[f]:
                s0 = f
                gap = 0
                while f < hi and (closed[f] or gap < 2):
                    gap = 0 if closed[f] else gap + 1
                    f += 1
                runs.append((s0, f - gap))
            else:
                f += 1
        if not runs:
            out.append((a, b))
            continue
        def run_key(r):
            if r[1] < a:
                dist = a - r[1]
            elif r[0] > b:
                dist = r[0] - b
            else:
                dist = 0
            # 同距離なら高域比の平均が低い区間（鼻音部はほぼ 0）を優先
            return (dist, float(ratio[r[0]:r[1]].mean()) if r[1] > r[0] else 1.0)
        run = min(runs, key=run_key)
        if run[1] - run[0] <= int(0.18 * rate):
            na, nb = run
        else:
            wlen = int(0.09 * rate)
            best, best_key = None, None
            for s0 in range(run[0], run[1] - wlen + 1):
                key = (float(energy[s0:s0 + wlen].mean()),
                       abs((s0 + wlen / 2) - (a + b) / 2) / rate)
                if best_key is None or key < best_key:
                    best, best_key = s0, key
            na, nb = best, best + wlen
        na = max(0, na - 1)
        nb = min(n, nb + 1)
        if nb - na < 2:
            nb = na + 2
        if nb - na > int(0.18 * rate):
            nb = na + int(0.18 * rate)
        # 両端を、高域比が 0.05 以下になる所まで切り詰める。低い母音は
        # 高域比 0.05-0.15 の尾を引くので、0.15 の区間のままだと
        # 次の母音まで閉じたままになる（run 51 の「あげま」指摘）
        trim = 0
        while nb - na > 2 and ratio[nb - 1] > 0.05 and trim < int(0.1 * rate):
            nb -= 1; trim += 1
        trim = 0
        while nb - na > 2 and ratio[na] > 0.05 and trim < int(0.1 * rate):
            na += 1; trim += 1
        out.append((na, nb))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vowels", required=True)
    ap.add_argument("--text", required=True, help="読み（かな）")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    d = json.load(open(args.vowels, encoding="utf-8"))
    rate = d["rate"]
    w, vol = d["w"], d["vol"]
    n = len(vol)

    sentences = parse_sentences(args.text)
    morae = [m for s in sentences for m in s]
    events = nucleus_events(w, vol, rate)
    groups, regions = split_event_groups(events, vol, rate)

    def align_two_pass(sv, grp):
        """1パス目で大まかに当て、対応点の補間を期待位置にして当て直す"""
        first = align_segment(sv, grp, rate, vol=vol)
        if len(first) < 2:
            return first
        exp = []
        for i, (mi, v) in enumerate(sv):
            if mi in first:
                exp.append(first[mi])
                continue
            prev = max(((k, first[sv[k][0]]) for k in range(i)
                        if sv[k][0] in first), default=None)
            nxt = min(((k, first[sv[k][0]]) for k in range(i + 1, len(sv))
                       if sv[k][0] in first), default=None)
            if prev and nxt:
                (pi, pf), (ni, nf) = prev, nxt
                exp.append(pf + (nf - pf) * (i - pi) / (ni - pi))
            elif prev:
                exp.append(prev[1] + (i - prev[0]) * rate * 0.11)
            elif nxt:
                exp.append(nxt[1] - (nxt[0] - i) * rate * 0.11)
            else:
                exp.append(grp[0][0])
        second = align_segment(sv, grp, rate, expected_override=exp,
                               sigma=max(rate * 0.09, 1.0))
        return second if len(second) >= len(first) else first

    # 文と発話区間の区切りは一致しない（文間の無音が短い／文中の間が長い）
    # ため、全体を1つとして2パス整列する。1パス目の対応点が局所レートになる。
    sv = [(i, v) for i, (c, v) in enumerate(morae) if v is not None]
    matched = align_two_pass(sv, events)

    anchors = sorted(matched.items())
    used_frames = set(matched.values())

    def onset_of(mi):
        if mi in matched:
            return matched[mi]
        # 未対応の閉唇モーラは、近傍の未使用の同母音イベントへ寄せる
        # （鼻音部を別母音と誤読して対応がずれた核を拾い直す）
        if morae[mi][0] in BILABIAL:
            prev_f = max((f for a, f in anchors if a < mi), default=-1)
            later = [f for a, f in anchors if a > mi]
            hi = later[1] if len(later) > 1 else (later[0] if later else 10 ** 9)
            for ef, ev in events:
                if ev == morae[mi][1] and prev_f < ef < hi and ef not in used_frames:
                    return ef
        prev = max(((a, f) for a, f in anchors if a < mi), default=None)
        nxt = min(((a, f) for a, f in anchors if a > mi), default=None)
        if prev and nxt:
            pa, pf = prev; na, nf = nxt
            return pf + (nf - pf) * (mi - pa) / (na - pa)
        if prev:
            return prev[1] + (mi - prev[0]) * rate * 0.11
        if nxt:
            return nxt[1] - (nxt[0] - mi) * rate * 0.11
        return None

    close = [0] * n
    marks = []
    for mi, (cons, v) in enumerate(morae):
        if cons not in BILABIAL:
            continue
        onset = onset_of(mi)
        if onset is None:
            continue
        lead = int((0.06 if cons == "m" else 0.08) * rate)
        a = max(0, int(onset) - lead)
        b = max(a + 1, int(onset) - int(0.005 * rate))
        for f in range(a, b):
            if 0 <= f < n:
                close[f] = 1
        marks.append((mi, cons, a / rate, b / rate, "実測" if mi in matched else "按分"))

    d["close"] = close
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(d, fh, ensure_ascii=False, separators=(",", ":"))
    total_vowels = sum(1 for _, v in morae if v is not None)
    print(f"morae={len(morae)} sentences={len(sentences)} groups={len(groups)} "
          f"events={len(events)} matched={len(matched)}/{total_vowels}")
    for mi, cons, s, e, how in marks:
        print(f"  mora {mi} ({cons}) close {s:.2f}-{e:.2f}s [{how}]")


if __name__ == "__main__":
    main()

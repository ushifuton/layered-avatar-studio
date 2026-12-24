#!/usr/bin/env python3
"""WAV をオフライン解析して母音タイムライン (.vowels.json) を作る。

Keshin2D (MIT, https://github.com/rotejin/Keshin2D) の js/lipsync.js の移植。
LPC でフォルマント F1/F2 を推定し、5母音の中心との log 距離のガウスで重みを出す。
リアルタイム版の read() の平滑化（音量 attack 30ms / release 75ms、重み τ50ms、
F1/F2 の 0.5 追従）を、rate 刻みのステップでそのまま再現する。

出力形式は avatar-performer 側の仕様（2026-11-27 CC 実装）:
  {"version":1, "rate":100, "vowels":"aiueo", "w":[[a,i,u,e,o],...], "vol":[...]}

使い方:
  analyze_vowels.py --wav perf-chat-NNN.wav --out perf-chat-NNN.vowels.json
  オプション: --rate 100 --scale 1.3 （母音中心の倍率。天子声用に 1.3 を既定）
"""
import argparse
import json
import math

import numpy as np
import soundfile as sf

VOWELS = ["a", "i", "u", "e", "o"]
BASE = {"a": (780.0, 1250.0), "i": (290.0, 2300.0), "u": (330.0, 1350.0),
        "e": (480.0, 1900.0), "o": (480.0, 850.0)}
GATE = 0.012
GAIN = 1.0
SIGMA = 0.2


def lpc(x, P):
    n = len(x)
    R = np.zeros(P + 1)
    for k in range(P + 1):
        R[k] = float(np.dot(x[k:], x[: n - k])) if k < n else 0.0
    if R[0] < 1e-9:
        return None
    R[0] *= 1.0001
    a = np.zeros(P + 1)
    a[0] = 1.0
    E = R[0]
    for i in range(1, P + 1):
        acc = R[i] + float(np.dot(a[1:i], R[i - 1:0:-1])) if i > 1 else R[i]
        k = -acc / E
        t = a.copy()
        for j in range(1, i):
            a[j] = t[j] + k * t[i - j]
        a[i] = k
        E *= 1 - k * k
        if E <= 0:
            return None
    return a


def formants(a, fs):
    P = len(a) - 1
    pk = []
    p2 = p1 = 0.0
    f = 150
    while f <= 3600:
        w = 2 * math.pi * f / fs
        re, im = 1.0, 0.0
        for k in range(1, P + 1):
            re += a[k] * math.cos(k * w)
            im -= a[k] * math.sin(k * w)
        p = 1.0 / (re * re + im * im)
        if p1 > p2 and p1 >= p and f > 190:
            pk.append((f - 20, p1))
        p2, p1 = p1, p
        f += 20
    return pk


def pick_f2(pk, f1):
    best = None
    lo = max(f1 + 250, 650)
    for f, p in pk:
        if lo <= f <= 3000 and (best is None or p > best[1]):
            best = (f, p)
    return best


def analyse_window(buf, sr, dec, fs, P):
    """buf: 原サンプルの窓 (float -1..1)。JS の analyse() 相当。"""
    rms = float(np.sqrt(np.mean(buf * buf))) if len(buf) else 0.0
    zc = int(np.sum((buf[1:] >= 0) != (buf[:-1] >= 0))) if len(buf) > 1 else 0
    zcr = zc * sr / (2 * len(buf)) if len(buf) else 0.0
    n = len(buf) // dec
    s = buf[: n * dec].reshape(n, dec).mean(axis=1)
    x = np.empty(n)
    prev = 0.0
    for i in range(n):
        x[i] = (s[i] - 0.97 * prev) * (0.54 - 0.46 * math.cos(2 * math.pi * i / (n - 1)))
        prev = s[i]
    f1 = f2 = 0.0
    if rms > GATE * 0.6:
        a = lpc(x, P)
        if a is not None:
            pk = formants(a, fs)
            c1 = next((q for q in pk if 220 <= q[0] <= 1200), None)
            if c1:
                f1 = c1[0]
                c2 = pick_f2(pk, f1)
                if c2:
                    f2 = c2[0]
    return rms, zcr, f1, f2


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wav", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--rate", type=int, default=100)
    ap.add_argument("--scale", type=float, default=1.3,
                    help="母音中心の倍率（声の高さ）。Keshin2D 既定 1.15、天子声は 1.3")
    args = ap.parse_args()

    data, sr = sf.read(args.wav, always_2d=False)
    if data.ndim > 1:
        data = data[:, 0]
    data = data.astype(np.float64)

    dec = max(1, round(sr / 11025))
    fs = sr / dec
    P = round(fs / 1000) + 3
    win = 2048  # JS の AnalyserNode fftSize
    hop = sr // args.rate
    n_frames = int(math.ceil(len(data) / hop))
    centers = {v: (BASE[v][0] * args.scale, BASE[v][1] * args.scale) for v in VOWELS}

    dt = 1.0 / args.rate
    st_vol = 0.0
    st_voiced = 0.0
    st_f1 = st_f2 = 0.0
    st_w = {v: 0.0 for v in VOWELS}
    out_w, out_vol = [], []
    raw_level = []

    for i in range(n_frames):
        start = i * hop
        buf = data[start:start + win]
        if len(buf) < win:
            buf = np.pad(buf, (0, win - len(buf)))
        rms, zcr, f1, f2 = analyse_window(buf, sr, dec, fs, P)
        level = min(1.0, max(0.0, (rms - GATE) / (GATE * 9))) * GAIN
        ok = f1 > 0 and f2 > 0 and zcr < 3000
        tau = 0.03 if level > st_vol else 0.075
        st_vol += (level - st_vol) * (1 - math.exp(-dt / tau))
        st_voiced += ((1.0 if (ok and level > 0.02) else 0.0) - st_voiced) * (1 - math.exp(-dt / 0.05))
        if ok and level > 0.02:
            st_f1 = st_f1 + (f1 - st_f1) * 0.5 if st_f1 else f1
            st_f2 = st_f2 + (f2 - st_f2) * 0.5 if st_f2 else f2
            d, s = {}, 0.0
            for v in VOWELS:
                aa = math.log(st_f1 / centers[v][0])
                bb = math.log(st_f2 / centers[v][1])
                d[v] = math.exp(-(aa * aa + bb * bb) / (2 * SIGMA * SIGMA)) + 1e-6
                s += d[v]
            k = 1 - math.exp(-dt / 0.05)
            for v in VOWELS:
                st_w[v] += (d[v] / s - st_w[v]) * k
        out_w.append([round(st_w[v], 3) for v in VOWELS])
        out_vol.append(round(st_vol, 3))
        raw_level.append(level)

    # 閉唇子音（ま・ば・ぱ行）の検出: 発話内部で生レベルが局所ピークの4割未満へ
    # 20〜100ms 落ちる区間を「唇が閉じた」とみなす。平滑化後の vol では
    # 圧縮と release で谷が消えるため、生レベルで判定する（2026-12-22 CC run48 の指摘）。
    close = [0] * n_frames
    W = max(2, int(0.15 * args.rate))          # 局所ピーク窓 ±150ms
    raw = raw_level
    cand = [False] * n_frames
    for i in range(n_frames):
        lo = max(0, i - W); hi = min(n_frames, i + W + 1)
        peak = max(raw[lo:hi]) if hi > lo else 0.0
        cand[i] = peak > 0.3 and raw[i] < 0.4 * peak
    i = 0
    while i < n_frames:
        if not cand[i]:
            i += 1
            continue
        j = i
        while j < n_frames and cand[j]:
            j += 1
        run = j - i
        if 2 <= run <= max(2, int(0.10 * args.rate)):
            # 谷の前後（±100ms）に局所ピークの半分以上の発話がある場合だけ採用。
            # 絶対値でなく相対値で見るので、小声の文でも拾える。
            lo = max(0, i - W); hi = min(n_frames, j + W)
            peak = max(raw[lo:hi]) if hi > lo else 0.0
            before = max(raw[max(0, i - 10):i], default=0.0)
            after = max(raw[j:min(n_frames, j + 10)], default=0.0)
            if before > 0.5 * peak and after > 0.5 * peak:
                for k in range(i, j):
                    close[k] = 1
        i = j

    obj = {"version": 1, "rate": args.rate, "vowels": "aiueo", "w": out_w, "vol": out_vol,
           "close": close}
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))
    dur = len(data) / sr
    print(f"{args.wav}: {dur:.2f}s -> {n_frames} frames @ {args.rate}fps "
          f"(sr={sr}, dec={dec}, fs={fs:.0f}, P={P}, scale={args.scale}) -> {args.out}")


if __name__ == "__main__":
    main()

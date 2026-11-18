# Not part of any suite: a helper for the B1 probe, run by hand; needs Python with Pillow (not a project dependency).
# B1 item 4: did the window change show? For each burst folder (artifacts/b1/frames/<arm>-<n>/f<idx>-<epoch ms>.png),
# each frame against the first: how many pixels differ (any channel by more than 8 of 255) and the largest difference,
# with the frame's time relative to the app's own "b1 window change" log line (found in the run's data folders).
# Usage: python -I tests/e2e/b1-frames-diff.py <frames dir> <temp dir holding cairn-e2e-data-*>
import glob, json, os, sys
from PIL import Image, ImageChops

frames_root, temp = sys.argv[1], sys.argv[2]
changes = []
for log in glob.glob(os.path.join(temp, "cairn-e2e-data-*", "logs", "main*.log")):
    for line in open(log, encoding="utf8"):
        if '"b1 window change"' in line:
            j = json.loads(line)
            changes.append(j["data"]["at"])
changes.sort()

for arm in sorted(os.listdir(frames_root)):
    files = sorted(glob.glob(os.path.join(frames_root, arm, "f*.png")))
    if not files:
        continue
    times = [int(os.path.basename(f).split("-")[1].split(".")[0]) for f in files]
    at = min(changes, key=lambda c: abs(c - times[0])) if changes else None
    base = Image.open(files[0]).convert("RGB")
    rows = []
    for f, t in zip(files, times):
        img = Image.open(f).convert("RGB")
        if img.size != base.size:
            rows.append((t, "size", img.size))
            continue
        diff = ImageChops.difference(base, img)
        bands = diff.split()
        mask = None
        for b in bands:
            m = b.point(lambda v: 255 if v > 8 else 0)
            mask = m if mask is None else ImageChops.lighter(mask, m)
        changed = sum(1 for v in mask.getdata() if v)
        rows.append((t, changed, max(b.getextrema()[1] for b in bands)))
    span = f"{times[0] - at:+d}..{times[-1] - at:+d} ms around the change" if at else "no change logged"
    moved = [r for r in rows if r[1] == "size" or r[1] > 0]
    print(f"{arm}: {len(files)} frames, {span}, mean gap {round((times[-1] - times[0]) / max(1, len(times) - 1))} ms; frames differing from the first: {len(moved)}")
    for t, changed, peak in moved[:12]:
        print(f"   {t - at if at else t:+6d} ms  {changed} px  peak {peak}")

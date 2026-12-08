# Slackmoji (Chrome extension)

Turn any image into a pack of Slack emoji (128x128, each under Slack's 128 KB limit), right in Chrome.
Everything happens on your computer; your images are never uploaded anywhere.

![Editing an image and cutting it out](screenshots/editor.png)

![The generated emoji pack](screenshots/emoji-pack.png)

## Install

1. Double-click the zip to unzip it, and move the `slackmoji-extension` folder somewhere permanent
   (e.g. your home folder). Chrome runs it from there, so don't delete or move it later.
2. Go to `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `slackmoji-extension` **folder** (the one with `manifest.json` in it).
   The zip itself can't be picked; it shows greyed out. Tip: press ⌘⇧G in the picker to paste a path.
4. Optional: click the puzzle-piece icon in the toolbar and pin **Slackmoji**.

## Use

- Click the Slackmoji toolbar icon, then drop, paste (⌘V) or choose an image, **or**
- Right-click any image on a webpage → **Make Slack emoji from this image**.

Download individual emoji, or **Download all (.zip)**, then upload them in Slack under **Add emoji**.

Once an image is loaded, the **Edit** panel next to it is where you rename the emoji and remove
backgrounds (AI cutout, magic brush, or brush).

### Framing

Once an image is loaded, a square on the edit image marks what the emoji will show (exported at 128×128,
the shape Slack uses). Pick the **Frame** tool (or press F), then drag the square to move it, scroll or pinch to
resize it (zoom 25%–400%), or use the arrow keys and +/−.
Every emoji in the pack, including the 2×2 giant one, uses this framing. **Fit** shows the whole image;
**Fill** zooms until it covers the square (tall subjects keep their top, so heads aren't cropped).
Accepting a cutout switches to **Fill** automatically; drag or zoom from there to adjust.

### Cutting people and things out of photos

Once an image is loaded, the **Cut out** editor sits under it and is always available. Every edit flows straight into
the emoji; there's nothing to accept. For photos, Slackmoji suggests clicking **Cut out subject (AI)**, which
removes the background in one step (Undo takes it back). **Reset to original** puts the photo back.

Fix what the AI missed, or cut things out by hand:

- **Magic brush** (M): the photo is split into small pieces that follow its edges. Hover to see the piece
  highlighted, click it, or drag across several, and release to apply. **Piece size** makes the pieces bigger or smaller.
- **Brush** (B): paint freehand for fine detail. **Brush size** sets its width.
- **Erase** (E) removes what you pick or paint; **Restore** (R) brings the photo back there.
  Erase only touches what's still showing and Restore only what was removed, so you can't nick the face by accident.
- **Undo** (or ⌘Z) takes back the last edit.
- **Learn from my edits** (on by default): the magic brush remembers the look of what you erase and restore,
  in this browser only. On later clicks, on this image or the next, it also picks neighboring pieces that look
  like what you erased (or restored) before; those show in a lighter tint before you click, so you can see what
  it's adding. **Forget** clears what it learned.
- The preview fills its box, and zooms to the cutout after **Cut out subject (AI)**. **Zoom to cutout** /
  **Show whole image** switches between the two.
- **Show removed parts** (off by default) shows what was cut away, tinted red behind your cutout; the slider sets how strongly.
  With it off, the editor shows exactly what goes into the emoji.
  Hold **Hold to compare** (or the O key) to see the original photo.

The cutout runs on your computer with the open [ormbg](https://huggingface.co/onnx-community/ormbg-ONNX)
model (Apache-2.0). The first cutout downloads the model (44 MB) from Hugging Face and the browser caches it;
your image is never uploaded. Expect a few seconds per cutout.

## Updating

Replace the folder with the new version, then click the reload icon on the Slackmoji card in `chrome://extensions`.

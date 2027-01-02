/**
 * ImageChaos.js - 图片混沌 (Image Chaos)
 *
 * 基于 Gilbert 空间填充曲线的可逆像素置换算法。
 * 把整幅图的像素按 Gilbert 曲线顺序重新排布到画布上，
 * 视觉上完全打散成噪声，但映射是可逆的，可无损还原。
 *
 * 混淆与解混淆使用同一张置换表：混淆是把源像素按曲线顺序写到目标位置，
 * 解混淆则按相反方向搬回去。支持多次叠加混淆。
 */
(function (global) {
  "use strict";

  // 浏览器内存与性能上限：超过则等比缩小后再处理
  var MAX_PIXELS = 2e7;
  var MAX_SIDE = 6e3;

  /**
   * 保留原有坐标接口。实际处理直接写入紧凑索引表，不为每个像素分配数组。
   */
  function gilbertCurve(w, h) {
    var coords = [];
    visitCurve(w, h, function (x, y) { coords.push([x, y]); });
    return coords;
  }

  function visitCurve(w, h, emit) {
    if (w >= h) {
      walk(0, 0, w, 0, 0, h, emit);
    } else {
      walk(0, 0, 0, h, w, 0, emit);
    }
  }

  function walk(x, y, ax, ay, bx, by, emit) {
    var w = Math.abs(ax + ay);
    var h = Math.abs(bx + by);
    var dax = Math.sign(ax), day = Math.sign(ay);
    var dbx = Math.sign(bx), dby = Math.sign(by);

    if (h === 1) {
      for (var i = 0; i < w; i++) { emit(x, y); x += dax; y += day; }
      return;
    }
    if (w === 1) {
      for (var j = 0; j < h; j++) { emit(x, y); x += dbx; y += dby; }
      return;
    }

    var ax2 = Math.floor(ax / 2), ay2 = Math.floor(ay / 2);
    var bx2 = Math.floor(bx / 2), by2 = Math.floor(by / 2);
    var w2 = Math.abs(ax2 + ay2);
    var h2 = Math.abs(bx2 + by2);

    if (2 * w > 3 * h) {
      if ((w2 % 2) && w > 2) { ax2 += dax; ay2 += day; }
      walk(x, y, ax2, ay2, bx, by, emit);
      walk(x + ax2, y + ay2, ax - ax2, ay - ay2, bx, by, emit);
    } else {
      if ((h2 % 2) && h > 2) { bx2 += dbx; by2 += dby; }
      walk(x, y, bx2, by2, ax2, ay2, emit);
      walk(x + bx2, y + by2, ax, ay, bx - bx2, by - by2, emit);
      walk(x + (ax - dax) + (bx2 - dbx), y + (ay - day) + (by2 - dby),
           -bx2, -by2, -(ax - ax2), -(ay - ay2), emit);
    }
  }

  function createPermutationMap(w, h) {
    var total = w * h;
    var curve = new Uint32Array(total);
    var cursor = 0;
    visitCurve(w, h, function (x, y) { curve[cursor++] = x + y * w; });
    return {
      width: w,
      height: h,
      total: total,
      curve: curve,
      offset: Math.round(((Math.sqrt(5) - 1) / 2) * total)
    };
  }

  function permuteImageData(srcData, dstData, mode, map) {
    var src = new Uint32Array(srcData.data.buffer, srcData.data.byteOffset, map.total);
    var dst = new Uint32Array(dstData.data.buffer, dstData.data.byteOffset, map.total);
    var curve = map.curve;
    var offset = map.offset;
    var total = map.total;

    if (mode === "dec") {
      for (var i = 0; i < total; i++) {
        dst[curve[i]] = src[curve[(i + offset) % total]];
      }
    } else {
      for (var j = 0; j < total; j++) {
        dst[curve[(j + offset) % total]] = src[curve[j]];
      }
    }
    return dstData;
  }

  function buildV3TailSources(map) {
    var count = map.width * 32;
    var tailStart = map.total - count;
    var sources = new Uint32Array(count);
    var found = 0;

    for (var i = 0; i < map.total; i++) {
      var dest = map.curve[(i + map.offset) % map.total];
      if (dest >= tailStart) {
        sources[dest - tailStart] = map.curve[i];
        found++;
      }
    }
    if (found !== count) throw new Error("V3 备份映射生成失败");
    return sources;
  }

  function writeV3Marker(ctx, width, imageHeight) {
    var totalHeight = imageHeight + 64;
    var bits = width.toString(2).padStart(16, "0") + imageHeight.toString(2).padStart(16, "0");
    var blocks = 34;

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, imageHeight + 32, width, 8);
    for (var i = 0; i < blocks; i++) {
      var x0 = Math.floor(i * width / blocks);
      var x1 = Math.floor((i + 1) * width / blocks);
      if (x1 <= x0) continue;
      if (i === 0) ctx.fillStyle = "#ff0000";
      else if (i === blocks - 1) ctx.fillStyle = "#0000ff";
      else ctx.fillStyle = bits[i - 1] === "1" ? "#ffffff" : "#000000";
      ctx.fillRect(x0, imageHeight + 40, x1 - x0, 24);
    }
    return totalHeight;
  }

  function readV3Dimensions(canvas) {
    var width = canvas.width;
    var height = canvas.height;
    if (width < 34 || height < 65) return null;

    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    var row = ctx.getImageData(0, height - 2, width, 1).data;
    var blockWidth = width / 34;
    function sample(block) {
      var x = Math.min(width - 1, Math.floor((block + 0.5) * blockWidth));
      var index = x * 4;
      return [row[index], row[index + 1], row[index + 2]];
    }

    var red = sample(0);
    var blue = sample(33);
    if (!(red[0] > red[1] + 40 && red[0] > red[2] + 40) ||
        !(blue[2] > blue[0] + 40 && blue[2] > blue[1] + 40)) return null;

    var bits = "";
    for (var i = 1; i <= 32; i++) {
      var rgb = sample(i);
      bits += (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) > 127 ? "1" : "0";
    }
    var imageWidth = parseInt(bits.slice(0, 16), 2);
    var imageHeight = parseInt(bits.slice(16), 2);
    if (imageWidth < 34 || imageHeight < 1 || imageWidth > 65535 || imageHeight > 65535) return null;

    var targetHeight = imageHeight + 64;
    var targetPixels = imageWidth * targetHeight;
    if (!Number.isSafeInteger(targetPixels) || targetPixels > 5e7) return null;
    var inputAspect = width / height;
    var targetAspect = imageWidth / targetHeight;
    if (Math.abs(inputAspect / targetAspect - 1) > 0.12) return null;

    return { width: imageWidth, imageHeight: imageHeight, targetHeight: targetHeight };
  }

  function encodeV3(srcCanvas) {
    var width = srcCanvas.width;
    var imageHeight = srcCanvas.height;
    if (width < 34) {
      return { canvas: transform(srcCanvas, "enc", false), isV3: false, legacyFallback: true };
    }
    if (imageHeight > 65535) throw new Error("图片高度超出 V3 标记范围");

    var totalHeight = imageHeight + 64;
    var canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = totalHeight;
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 32);

    var imageData = ctx.getImageData(0, 0, width, totalHeight);
    var pixels = imageData.data;
    for (var y = 0; y < 32; y++) {
      for (var x = 0; x < width; x++) {
        var top = (y * width + x) * 4;
        var bottom = ((totalHeight - 32 + y) * width + x) * 4;
        pixels[top] = pixels[top + 1] = pixels[top + 2] = 255;
        pixels[top + 3] = 255;
        pixels[bottom] = pixels[bottom + 1] = pixels[bottom + 2] = 255;
        pixels[bottom + 3] = 255;
      }
    }

    var map = createPermutationMap(width, totalHeight);
    var tailSources = buildV3TailSources(map);
    var source32 = new Uint32Array(pixels.buffer, pixels.byteOffset, map.total);
    var backupStart = (imageHeight + 32) * width;
    var backupPixels = new Uint32Array(tailSources.length);
    for (var i = 0; i < tailSources.length; i++) {
      backupPixels[i] = source32[tailSources[i]];
    }
    for (var j = 0; j < tailSources.length; j++) {
      source32[backupStart + j] = backupPixels[j];
    }

    var shuffled = permuteImageData(imageData, ctx.createImageData(width, totalHeight), "enc", map);
    ctx.putImageData(shuffled, 0, 0);
    writeV3Marker(ctx, width, imageHeight);
    return { canvas: canvas, isV3: true, resized: false };
  }

  function decodeV3(srcCanvas) {
    var dimensions = readV3Dimensions(srcCanvas);
    if (!dimensions) {
      return { canvas: transform(srcCanvas, "dec", false), isV3: false, resized: false };
    }

    var width = dimensions.width;
    var totalHeight = dimensions.targetHeight;
    var imageHeight = dimensions.imageHeight;
    var resized = srcCanvas.width !== width || srcCanvas.height !== totalHeight;
    var work = document.createElement("canvas");
    work.width = width;
    work.height = totalHeight;
    var ctx = work.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0, width, totalHeight);

    var imageData = ctx.getImageData(0, 0, width, totalHeight);
    var map = createPermutationMap(width, totalHeight);
    var tailSources = buildV3TailSources(map);
    var decoded = permuteImageData(imageData, ctx.createImageData(width, totalHeight), "dec", map);
    var decoded32 = new Uint32Array(decoded.data.buffer, decoded.data.byteOffset, map.total);
    var backupStart = (imageHeight + 32) * width;
    var backupPixels = new Uint32Array(tailSources.length);
    for (var i = 0; i < tailSources.length; i++) {
      backupPixels[i] = decoded32[backupStart + i];
    }
    for (var j = 0; j < tailSources.length; j++) {
      decoded32[tailSources[j]] = backupPixels[j];
    }
    ctx.putImageData(decoded, 0, 0);

    var output = document.createElement("canvas");
    output.width = width;
    output.height = imageHeight;
    output.getContext("2d", { willReadFrequently: true })
      .drawImage(work, 0, 32, width, imageHeight, 0, 0, width, imageHeight);
    return { canvas: output, isV3: true, resized: resized };
  }

  /**
   * 对 canvas 做一次混淆或解混淆，默认返回新的 canvas。
   * @param {HTMLCanvasElement} srcCanvas 源画布
   * @param {"enc"|"dec"} mode enc=混淆 dec=解混淆
   * @param {boolean} [inPlace] 批处理可复用临时画布，减少大图内存占用
   */
  function transform(srcCanvas, mode, inPlace) {
    var w = srcCanvas.width;
    var h = srcCanvas.height;
    if (!w || !h) throw new Error("图片尺寸无效");

    var srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true });
    var srcData = srcCtx.getImageData(0, 0, w, h);
    var dstCanvas = inPlace ? srcCanvas : document.createElement("canvas");
    if (!inPlace) {
      dstCanvas.width = w;
      dstCanvas.height = h;
    }
    var dstCtx = dstCanvas.getContext("2d", { willReadFrequently: true });
    var dstData = dstCtx.createImageData(w, h);
    var map = createPermutationMap(w, h);
    permuteImageData(srcData, dstData, mode, map);

    dstCtx.putImageData(dstData, 0, 0);
    return dstCanvas;
  }

  /**
   * 把任意图片源转换为尺寸合规的 canvas（过大则等比缩小）。
   */
  function toCanvas(source, maxPixels, maxSide) {
    maxPixels = maxPixels || MAX_PIXELS;
    maxSide = maxSide || MAX_SIDE;

    var w = source.naturalWidth || source.width;
    var h = source.naturalHeight || source.height;
    if (!w || !h) throw new Error("图片尺寸无效");

    var pixels = w * h;
    var scale = Math.min(
      Math.sqrt(maxPixels / pixels),
      maxSide / w,
      maxSide / h,
      1
    );

    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));

    var canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (cw === w && ch === h) {
      ctx.drawImage(source, 0, 0);
    } else {
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(source, 0, 0, cw, ch);
    }
    return canvas;
  }

  global.ImageChaos = {
    gilbertCurve: gilbertCurve,
    transform: transform,
    transformV3: function (srcCanvas, mode) {
      return mode === "enc" ? encodeV3(srcCanvas) : decodeV3(srcCanvas);
    },
    toCanvas: toCanvas,
    MAX_PIXELS: MAX_PIXELS,
    MAX_SIDE: MAX_SIDE
  };
})(window);

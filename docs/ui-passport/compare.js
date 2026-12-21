"use strict";

// This file is shared by the offline viewer and the repository test.
function compareFrames(a, b) {
  const {width:w, height:h} = a;
  if (w !== b.width || h !== b.height) {
    return {error:"Размеры различаются. До — " + w + " × " + h + ", после — " +
      b.width + " × " + b.height + " px. Снимите одну и ту же область без изменения масштаба."};
  }
  if (w*h > 12000000 || w > 16384 || h > 16384) {
    return {error:"Снимите меньшую область для сравнения, до 12 мегапикселей и 16 384 px по стороне."};
  }
  // Delay reading both canvases until dimensions have been validated.
  const x = a.read().data;
  const diff = b.read();
  const y = diff.data;
  let count = 0;
  for (let i=0; i<x.length; i+=4) {
    const changed = Math.max(Math.abs(x[i]-y[i]), Math.abs(x[i+1]-y[i+1]),
      Math.abs(x[i+2]-y[i+2]), Math.abs(x[i+3]-y[i+3])) > 24;
    if (changed) count++;
    y[i] = changed ? 255 : 30;
    y[i+1] = changed ? 164 : 31;
    y[i+2] = changed ? 98 : 33;
    y[i+3] = 255;
  }
  return {count, diff};
}

if (typeof module !== "undefined") module.exports = compareFrames;

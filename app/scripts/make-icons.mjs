// 生成 PWA 图标（无第三方依赖，用 zlib 手写 PNG）
// 2x 超采样后降采样，得到平滑边缘。
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')

const ACCENT = [180, 83, 9]
const WHITE = [255, 253, 249]

const S = 1536 // 超采样画布（192*8 与 512*3 的公倍数）
const px = new Uint8Array(S * S * 4)

function put(x, y, c, a = 1) {
  if (x < 0 || y < 0 || x >= S || y >= S) return
  const i = (y * S + x) * 4
  px[i] = px[i] * (1 - a) + c[0] * a
  px[i + 1] = px[i + 1] * (1 - a) + c[1] * a
  px[i + 2] = px[i + 2] * (1 - a) + c[2] * a
  px[i + 3] = 255
}

function fillAll(c) {
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) put(x, y, c)
}

function roundRect(x0, y0, x1, y1, r, c) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const dx = x < x0 + r ? x0 + r - x : x > x1 - 1 - r ? x - (x1 - 1 - r) : 0
      const dy = y < y0 + r ? y0 + r - y : y > y1 - 1 - r ? y - (y1 - 1 - r) : 0
      if (dx * dx + dy * dy > r * r) continue
      put(x, y, c)
    }
  }
}

// 设计坐标基于 1024，统一放大到 1536
const K = S / 1024
const R = (x0, y0, x1, y1, r, c) =>
  roundRect(Math.round(x0 * K), Math.round(y0 * K), Math.round(x1 * K), Math.round(y1 * K), Math.round(r * K), c)

fillAll(ACCENT)
// 纸页
R(232, 208, 792, 816, 56, WHITE)
// 文字行
R(320, 352, 704, 396, 22, ACCENT)
R(320, 456, 640, 500, 22, ACCENT)
R(320, 560, 576, 604, 22, ACCENT)
// 光标
R(320, 664, 328, 736, 4, ACCENT)

// 降采样到 512 / 192
function downscale(size) {
  const f = S / size
  if (!Number.isInteger(f)) throw new Error(`非整数缩放: ${S}/${size}`)
  const out = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        n = 0
      for (let sy = 0; sy < f; sy++) {
        for (let sx = 0; sx < f; sx++) {
          const i = ((y * f + sy) * S + (x * f + sx)) * 4
          r += px[i]
          g += px[i + 1]
          b += px[i + 2]
          a += px[i + 3]
          n++
        }
      }
      const o = (y * size + x) * 4
      out[o] = Math.round(r / n)
      out[o + 1] = Math.round(g / n)
      out[o + 2] = Math.round(b / n)
      out[o + 3] = Math.round(a / n)
    }
  }
  return out
}

// --- 最小 PNG 编码器 ---
const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type, 'ascii')
  const body = Buffer.concat([typeBuf, data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function encodePng(rgba, size) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

for (const size of [192, 512]) {
  const png = encodePng(downscale(size), size)
  writeFileSync(join(OUT, `icon-${size}.png`), png)
  console.log(`icon-${size}.png  ${png.length} bytes`)
}

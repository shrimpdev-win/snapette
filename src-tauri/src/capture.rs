//! Screen capture with GDI. All coordinates are global physical pixels.

use std::ptr::null_mut;
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject,
    SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HALFTONE,
    HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

const HGDI_ERROR: HGDIOBJ = (-1isize) as HGDIOBJ;

/// Captured pixels, RGBA, top-down.
pub struct Shot {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl Shot {
    /// 8-byte little-endian (width, height) header followed by RGBA — what the renderers expect.
    pub fn into_framed(self) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + self.rgba.len());
        out.extend_from_slice(&self.width.to_le_bytes());
        out.extend_from_slice(&self.height.to_le_bytes());
        out.extend_from_slice(&self.rgba);
        out
    }
}

/// Compute output dimensions and RGBA byte length with overflow protection.
pub(crate) fn scaled_dimensions(w: i32, h: i32, max_edge: u32) -> Result<(u32, u32, usize), String> {
    if w <= 0 || h <= 0 {
        return Err("empty rect".into());
    }
    let k = if max_edge > 0 { (max_edge as f64 / w.max(h) as f64).min(1.0) } else { 1.0 };
    let ow = ((w as f64 * k).round() as i64).clamp(1, i32::MAX as i64) as u32;
    let oh = ((h as f64 * k).round() as i64).clamp(1, i32::MAX as i64) as u32;
    let bytes = (ow as usize)
        .checked_mul(oh as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "capture dimensions overflow".to_string())?;
    Ok((ow, oh, bytes))
}

struct ScreenDc(HDC);
impl Drop for ScreenDc {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                ReleaseDC(null_mut(), self.0);
            }
        }
    }
}

struct MemDc(HDC);
impl Drop for MemDc {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                DeleteDC(self.0);
            }
        }
    }
}

struct Bitmap(HBITMAP);
impl Drop for Bitmap {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                DeleteObject(self.0);
            }
        }
    }
}

/// Capture the screen rect (x, y, w, h), scaled down so the longest edge is at most `max_edge` (0 = full size).
pub fn capture(x: i32, y: i32, w: i32, h: i32, max_edge: u32) -> Result<Shot, String> {
    let (ow_u32, oh_u32, buf_len) = scaled_dimensions(w, h, max_edge)?;
    let (ow, oh) = (ow_u32 as i32, oh_u32 as i32);
    unsafe {
        let screen = ScreenDc(GetDC(null_mut()));
        if screen.0.is_null() {
            return Err("GetDC failed".into());
        }
        let mem = MemDc(CreateCompatibleDC(screen.0));
        if mem.0.is_null() {
            return Err("CreateCompatibleDC failed".into());
        }
        let bmp = Bitmap(CreateCompatibleBitmap(screen.0, ow, oh));
        if bmp.0.is_null() {
            return Err("CreateCompatibleBitmap failed".into());
        }
        let old = SelectObject(mem.0, bmp.0);
        if old.is_null() || old == HGDI_ERROR {
            return Err("SelectObject failed".into());
        }
        let ok = if ow == w && oh == h {
            BitBlt(mem.0, 0, 0, w, h, screen.0, x, y, SRCCOPY | CAPTUREBLT) != 0
        } else {
            SetStretchBltMode(mem.0, HALFTONE);
            SetBrushOrgEx(mem.0, 0, 0, null_mut());
            StretchBlt(mem.0, 0, 0, ow, oh, screen.0, x, y, w, h, SRCCOPY | CAPTUREBLT) != 0
        };
        // GDI contract: the bitmap passed to GetDIBits must NOT be selected into a DC.
        let restored = SelectObject(mem.0, old);
        if restored.is_null() || restored == HGDI_ERROR {
            drop(mem); // Release the DC's selection before the bitmap is deleted.
            return Err("could not deselect capture bitmap".into());
        }
        if !ok {
            return Err("screen capture failed".into());
        }
        let mut rgba = vec![0u8; buf_len];
        let mut bi: BITMAPINFO = std::mem::zeroed();
        bi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: ow,
            biHeight: -oh, // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..std::mem::zeroed()
        };
        let lines = GetDIBits(mem.0, bmp.0, 0, oh_u32, rgba.as_mut_ptr().cast(), &mut bi, DIB_RGB_COLORS);
        if lines != oh {
            return Err("screen capture failed".into());
        }
        // BGRA -> RGBA, opaque
        for px in rgba.as_chunks_mut::<4>().0 {
            px.swap(0, 2);
            px[3] = 255;
        }
        Ok(Shot { width: ow_u32, height: oh_u32, rgba })
    }
}

pub fn cursor() -> (i32, i32) {
    let mut p = POINT { x: 0, y: 0 };
    unsafe {
        GetCursorPos(&mut p);
    }
    (p.x, p.y)
}

/// Deterministic test image for --smoke runs: six colour bands over a gradient strip.
pub fn synthetic(w: u32, h: u32) -> Shot {
    const BANDS: [[u8; 3]; 6] = [[27, 42, 74], [232, 115, 90], [246, 193, 119], [140, 90, 122], [78, 59, 99], [42, 33, 64]];
    let len = (w as usize)
        .checked_mul(h as usize)
        .and_then(|px| px.checked_mul(4))
        .expect("synthetic image dimensions overflow");
    let mut rgba = vec![0u8; len];
    let wu = w as usize;
    for y in 0..h as usize {
        for x in 0..wu {
            let c = if y as f64 > h as f64 * 0.8 {
                let v = ((x as f64 / w as f64) * 255.0).round() as u8;
                [v, 120, 255 - v]
            } else {
                BANDS[((x as f64 / w as f64 * 6.0) as usize).min(5)]
            };
            let p = (y * wu + x) * 4;
            rgba[p..p + 4].copy_from_slice(&[c[0], c[1], c[2], 255]);
        }
    }
    Shot { width: w, height: h, rgba }
}

/// Encode RGBA as PNG (used for smoke-test screenshots).
pub fn png(shot: &Shot) -> Vec<u8> {
    let expected = (shot.width as usize)
        .checked_mul(shot.height as usize)
        .and_then(|px| px.checked_mul(4));
    if shot.width == 0 || shot.height == 0 || expected != Some(shot.rgba.len()) {
        return Vec::new();
    }
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, shot.width, shot.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let Ok(mut w) = enc.write_header() else {
            return Vec::new();
        };
        if w.write_image_data(&shot.rgba).is_err() {
            return Vec::new();
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scaled_dimensions_validates_bounds_and_scales() {
        assert!(scaled_dimensions(0, 100, 0).is_err());
        assert!(scaled_dimensions(100, -1, 0).is_err());
        assert_eq!(scaled_dimensions(1920, 1080, 0).unwrap(), (1920, 1080, 1920 * 1080 * 4));
        assert_eq!(scaled_dimensions(1920, 1080, 220).unwrap(), (220, 124, 220 * 124 * 4));
        assert_eq!(scaled_dimensions(100, 50, 220).unwrap(), (100, 50, 100 * 50 * 4));
        // Thin sliver clamps scaled short edge to at least 1px.
        assert_eq!(scaled_dimensions(10000, 1, 100).unwrap(), (100, 1, 400));
        // Large dimensions that would overflow i32 in ow * oh * 4 still succeed safely on 64-bit usize.
        let (ow, oh, bytes) = scaled_dimensions(30000, 20000, 0).unwrap();
        assert_eq!((ow, oh), (30000, 20000));
        assert_eq!(bytes, 30000usize * 20000usize * 4usize);
    }

    #[test]
    fn capture_rejects_empty_rect_without_gdi() {
        assert!(capture(0, 0, 0, 10, 0).is_err());
        assert!(capture(0, 0, 10, -5, 0).is_err());
    }

    #[test]
    fn framed_and_png_handle_valid_and_invalid_shots() {
        let shot = synthetic(12, 8);
        assert_eq!(shot.rgba.len(), 12 * 8 * 4);
        let encoded = png(&shot);
        assert!(encoded.starts_with(b"\x89PNG\r\n\x1a\n"));

        let framed = shot.into_framed();
        assert_eq!(&framed[0..4], &12u32.to_le_bytes());
        assert_eq!(&framed[4..8], &8u32.to_le_bytes());
        assert_eq!(framed.len(), 8 + 12 * 8 * 4);

        assert!(png(&Shot { width: 0, height: 8, rgba: vec![] }).is_empty());
        assert!(png(&Shot { width: 4, height: 4, rgba: vec![0; 12] }).is_empty());
    }
}

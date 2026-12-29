use crate::error::{Result, try_vec, try_with_capacity};

/// 8-bit sRGB RGBA with straight alpha.
#[derive(Clone, PartialEq, Eq)]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl std::fmt::Debug for Pixels {
    // Never print pixel data.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Pixels({}x{})", self.width, self.height)
    }
}

impl Pixels {
    pub fn new(width: u32, height: u32, data: Vec<u8>) -> Self {
        assert_eq!(data.len(), width as usize * height as usize * 4);
        Self { width, height, data }
    }

    pub fn try_clone(&self) -> Result<Self> {
        let mut data = try_with_capacity(self.data.len())?;
        data.extend_from_slice(&self.data);
        Ok(Self::new(self.width, self.height, data))
    }

    pub fn is_opaque(&self) -> bool {
        self.data.as_chunks::<4>().0.iter().all(|p| p[3] == 255)
    }

    /// Turns clockwise by `quarter_turns`, then mirrors left to right if `flip_h`.
    /// All eight image orientations can be written this way.
    pub fn oriented(&self, quarter_turns: u8, flip_h: bool) -> Result<Self> {
        const TILE: usize = 64;
        let (w, h) = (self.width as usize, self.height as usize);
        let (iw, ih) = (w as isize, h as isize);
        // Source index of the first output pixel, and how it moves per output column and row.
        let (mut start, mut step_x, step_y) = match quarter_turns % 4 {
            0 => (0, 1, iw),
            1 => ((ih - 1) * iw, -iw, 1),
            2 => (ih * iw - 1, -1, -iw),
            _ => (iw - 1, iw, -1),
        };
        let (out_w, out_h) = if quarter_turns % 2 == 1 { (h, w) } else { (w, h) };
        if flip_h {
            start += step_x * (out_w as isize - 1);
            step_x = -step_x;
        }

        let src = self.data.as_chunks::<4>().0;
        let mut data = try_vec(0u8, self.data.len())?;
        let dst = data.as_chunks_mut::<4>().0;
        // Square tiles keep both sides in cache when rows become columns.
        for ty in (0..out_h).step_by(TILE) {
            for tx in (0..out_w).step_by(TILE) {
                let x_end = (tx + TILE).min(out_w);
                for y in ty..(ty + TILE).min(out_h) {
                    let mut index = start + step_y * y as isize + step_x * tx as isize;
                    for out in &mut dst[y * out_w + tx..y * out_w + x_end] {
                        *out = src[index as usize];
                        index += step_x;
                    }
                }
            }
        }
        Ok(Self::new(out_w as u32, out_h as u32, data))
    }
}

use crate::pixels::Pixels;

const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];

/// Exposure, contrast and saturation in one pass. Alpha is never touched.
pub fn adjust(pixels: &mut Pixels, exposure: f64, contrast: f64, saturation: f64) {
    if exposure == 0.0 && contrast == 0.0 && saturation == 0.0 {
        return;
    }
    let table = tone_table(exposure, contrast);
    let data = pixels.data.as_chunks_mut::<4>().0;
    if saturation == 0.0 {
        let bytes = table.map(to_u8);
        for p in data {
            p[0] = bytes[usize::from(p[0])];
            p[1] = bytes[usize::from(p[1])];
            p[2] = bytes[usize::from(p[2])];
        }
        return;
    }
    let s = (1.0 + saturation / 100.0) as f32;
    for p in data {
        let c = [table[usize::from(p[0])], table[usize::from(p[1])], table[usize::from(p[2])]];
        let luma = c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
        p[0] = to_u8(luma + (c[0] - luma) * s);
        p[1] = to_u8(luma + (c[1] - luma) * s);
        p[2] = to_u8(luma + (c[2] - luma) * s);
    }
}

pub(crate) fn to_u8(v: f32) -> u8 {
    // The cast saturates, so it also clamps.
    (v * 255.0 + 0.5) as u8
}

fn tone_table(exposure: f64, contrast: f64) -> [f32; 256] {
    let gain = exposure.exp2();
    let factor =
        if contrast <= 0.0 { 1.0 + contrast / 100.0 } else { 1.0 + 3.0 * contrast / 100.0 };
    std::array::from_fn(|i| {
        let mut v = i as f64 / 255.0;
        if exposure != 0.0 {
            let linear = if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
            let lit = (linear * gain).min(1.0);
            v = if lit <= 0.003_130_8 { lit * 12.92 } else { 1.055 * lit.powf(1.0 / 2.4) - 0.055 };
        }
        if contrast != 0.0 {
            v = ((v - 0.5) * factor + 0.5).clamp(0.0, 1.0);
        }
        v as f32
    })
}

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder};

use crate::error::{EngineError, Result, try_with_capacity};
use crate::pixels::Pixels;

/// Only pixels go in, so nothing else from the source can come out.
pub fn encode_png(pixels: &Pixels) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::Adaptive);
    let written = if pixels.is_opaque() {
        let rgb = to_rgb(pixels, [0; 3])?;
        encoder.write_image(&rgb, pixels.width, pixels.height, ExtendedColorType::Rgb8)
    } else {
        encoder.write_image(&pixels.data, pixels.width, pixels.height, ExtendedColorType::Rgba8)
    };
    written.map_err(encode_error)?;
    Ok(out)
}

/// `background` shows through transparent pixels, because JPEG has no alpha.
pub fn encode_jpeg(pixels: &Pixels, quality: u8, background: [u8; 3]) -> Result<Vec<u8>> {
    if !(1..=100).contains(&quality) {
        return Err(EngineError::InvalidState("quality must be from 1 to 100".into()));
    }
    let rgb = to_rgb(pixels, background)?;
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, quality)
        .write_image(&rgb, pixels.width, pixels.height, ExtendedColorType::Rgb8)
        .map_err(encode_error)?;
    Ok(out)
}

fn to_rgb(pixels: &Pixels, background: [u8; 3]) -> Result<Vec<u8>> {
    let mut rgb = try_with_capacity(pixels.data.len() / 4 * 3)?;
    for &[r, g, b, a] in pixels.data.as_chunks::<4>().0 {
        if a == 255 {
            rgb.extend_from_slice(&[r, g, b]);
        } else {
            let a = u32::from(a);
            let mix =
                |c: u8, bg: u8| ((u32::from(c) * a + u32::from(bg) * (255 - a) + 127) / 255) as u8;
            rgb.extend_from_slice(&[
                mix(r, background[0]),
                mix(g, background[1]),
                mix(b, background[2]),
            ]);
        }
    }
    Ok(rgb)
}

fn encode_error(error: image::ImageError) -> EngineError {
    match error {
        image::ImageError::Limits(_) => EngineError::OutOfMemory,
        other => EngineError::InvalidState(format!("could not write the file: {other}")),
    }
}

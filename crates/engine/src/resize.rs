use fast_image_resize::images::{Image, ImageRef};
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};

use crate::error::{EngineError, Result, try_vec};
use crate::pixels::Pixels;

/// Lanczos3. Colour is premultiplied while scaling, unless the image is opaque.
pub fn resize(pixels: &Pixels, width: u32, height: u32) -> Result<Pixels> {
    if (width, height) == (pixels.width, pixels.height) {
        return pixels.try_clone();
    }
    let whole = [0.0, 0.0, f64::from(pixels.width), f64::from(pixels.height)];
    resize_part(pixels, whole, width, height)
}

/// Scales one part of the image: left, top, width and height in source pixels, fractions allowed.
pub fn resize_part(pixels: &Pixels, part: [f64; 4], width: u32, height: u32) -> Result<Pixels> {
    let [left, top, part_width, part_height] = part;
    let failed =
        |e: &dyn std::fmt::Display| EngineError::InvalidState(format!("could not resize: {e}"));
    let source = ImageRef::new(pixels.width, pixels.height, &pixels.data, PixelType::U8x4)
        .map_err(|e| failed(&e))?;
    let mut data = try_vec(0u8, width as usize * height as usize * 4)?;
    let mut target =
        Image::from_slice_u8(width, height, &mut data, PixelType::U8x4).map_err(|e| failed(&e))?;
    let options = ResizeOptions::new()
        .resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3))
        .crop(left, top, part_width, part_height)
        .use_alpha(!pixels.is_opaque());
    Resizer::new().resize(&source, &mut target, &options).map_err(|e| failed(&e))?;
    drop(target);
    Ok(Pixels::new(width, height, data))
}

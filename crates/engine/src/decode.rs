use std::io::Cursor;

use image::codecs::{jpeg::JpegDecoder, png::PngDecoder, webp::WebPDecoder};
use image::error::{ImageError, LimitErrorKind};
use image::metadata::Orientation;
use image::{ColorType, ImageDecoder};
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};

use crate::error::{EngineError, Result, try_vec, try_with_capacity};
use crate::pixels::Pixels;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Jpeg,
    Png,
    WebP,
}

impl Format {
    pub fn name(self) -> &'static str {
        match self {
            Self::Jpeg => "jpeg",
            Self::Png => "png",
            Self::WebP => "webp",
        }
    }

    /// Looks at the content only; the file extension is never trusted.
    pub fn detect(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            Some(Self::Jpeg)
        } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            Some(Self::Png)
        } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
            Some(Self::WebP)
        } else {
            None
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Warning {
    ColorProfileIgnored,
}

impl Warning {
    pub fn code(self) -> &'static str {
        match self {
            Self::ColorProfileIgnored => "color_profile_ignored",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub max_file_bytes: usize,
    pub max_pixels: u64,
    pub max_side: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Self { max_file_bytes: 100_000_000, max_pixels: 50_000_000, max_side: 16_384 }
    }
}

impl Limits {
    pub fn check_size(&self, width: u32, height: u32) -> Result<()> {
        if width > self.max_side || height > self.max_side {
            return Err(EngineError::TooLarge(format!(
                "The image is {width} x {height}; the longest side allowed is {}",
                self.max_side
            )));
        }
        if u64::from(width) * u64::from(height) > self.max_pixels {
            return Err(EngineError::TooLarge(format!(
                "The image is {width} x {height}; the limit is {} megapixels",
                self.max_pixels / 1_000_000
            )));
        }
        Ok(())
    }
}

#[derive(Debug)]
pub struct Decoded {
    pub pixels: Pixels,
    pub format: Format,
    pub warnings: Vec<Warning>,
}

pub fn decode(bytes: &[u8], limits: &Limits) -> Result<Decoded> {
    if bytes.len() > limits.max_file_bytes {
        return Err(EngineError::TooLarge(format!(
            "The file is larger than {} MB",
            limits.max_file_bytes / 1_000_000
        )));
    }
    let format = Format::detect(bytes).ok_or_else(|| {
        EngineError::UnsupportedFormat("Only JPEG, PNG and WebP images can be opened".into())
    })?;

    // Enough for 16-bit RGBA, the largest thing a decoder has to hold.
    let mut decoder_limits = image::Limits::no_limits();
    decoder_limits.max_image_width = Some(limits.max_side);
    decoder_limits.max_image_height = Some(limits.max_side);
    decoder_limits.max_alloc = Some(limits.max_pixels * 8 + 16 * 1024 * 1024);

    let input = Cursor::new(bytes);
    let raw = match format {
        Format::Jpeg => {
            if jpeg_components(bytes) == Some(4) {
                return Err(EngineError::UnsupportedFormat(
                    "CMYK images are not supported; convert the image to RGB first".into(),
                ));
            }
            read(JpegDecoder::new(input), decoder_limits, limits)?
        }
        Format::Png => {
            read(PngDecoder::with_limits(input, decoder_limits.clone()), decoder_limits, limits)?
        }
        Format::WebP => read(WebPDecoder::new(input), decoder_limits, limits)?,
    };

    let mut warnings = Vec::new();
    let (pixels, profile_ok) = to_srgb_rgba(raw.color, raw.data, raw.icc.as_deref())?;
    if !profile_ok {
        warnings.push(Warning::ColorProfileIgnored);
    }
    let pixels = Pixels::new(raw.width, raw.height, pixels);
    let (turns, flip) = match raw.orientation {
        Orientation::NoTransforms => (0, false),
        Orientation::Rotate90 => (1, false),
        Orientation::Rotate180 => (2, false),
        Orientation::Rotate270 => (3, false),
        Orientation::FlipHorizontal => (0, true),
        Orientation::FlipVertical => (2, true),
        Orientation::Rotate90FlipH => (1, true),
        Orientation::Rotate270FlipH => (3, true),
    };
    let pixels = if (turns, flip) == (0, false) { pixels } else { pixels.oriented(turns, flip)? };
    Ok(Decoded { pixels, format, warnings })
}

struct Raw {
    width: u32,
    height: u32,
    color: ColorType,
    orientation: Orientation,
    icc: Option<Vec<u8>>,
    data: Vec<u8>,
}

fn read<D: ImageDecoder>(
    decoder: image::ImageResult<D>,
    decoder_limits: image::Limits,
    limits: &Limits,
) -> Result<Raw> {
    let mut decoder = decoder.map_err(from_image_error)?;
    let (width, height) = decoder.dimensions();
    limits.check_size(width, height)?;
    if width == 0 || height == 0 {
        return Err(EngineError::CorruptFile("the image is empty".into()));
    }
    decoder.set_limits(decoder_limits).map_err(from_image_error)?;
    // Damaged metadata must not stop the picture from opening.
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let icc = decoder.icc_profile().unwrap_or(None);
    let color = decoder.color_type();
    let mut data = try_vec(0u8, decoder.total_bytes() as usize)?;
    decoder.read_image(&mut data).map_err(from_image_error)?;
    Ok(Raw { width, height, color, orientation, icc, data })
}

fn from_image_error(error: ImageError) -> EngineError {
    match error {
        ImageError::Limits(e) => match e.kind() {
            LimitErrorKind::InsufficientMemory => {
                EngineError::TooLarge("The image needs too much memory to decode".into())
            }
            _ => EngineError::TooLarge("The image dimensions are too large".into()),
        },
        ImageError::Unsupported(_) => {
            EngineError::UnsupportedFormat("This kind of image is not supported".into())
        }
        other => EngineError::CorruptFile(other.to_string()),
    }
}

/// Number of colour components from the first frame header, or `None` if there isn't one.
fn jpeg_components(bytes: &[u8]) -> Option<u8> {
    let mut at = 2;
    loop {
        while *bytes.get(at)? != 0xFF {
            at += 1;
        }
        while *bytes.get(at)? == 0xFF {
            at += 1;
        }
        let marker = bytes[at];
        at += 1;
        match marker {
            0x00 | 0x01 | 0xD0..=0xD8 => continue,
            0xD9 | 0xDA => return None,
            0xC0..=0xCF if !matches!(marker, 0xC4 | 0xC8 | 0xCC) => {
                return bytes.get(at + 7).copied();
            }
            _ => {
                let len = u16::from_be_bytes([*bytes.get(at)?, *bytes.get(at + 1)?]);
                at += usize::from(len.max(2));
            }
        }
    }
}

/// Converts decoder output to 8-bit sRGB RGBA. The flag is false if a profile had to be ignored.
fn to_srgb_rgba(color: ColorType, data: Vec<u8>, icc: Option<&[u8]>) -> Result<(Vec<u8>, bool)> {
    let data = match color {
        ColorType::L16 | ColorType::La16 | ColorType::Rgb16 | ColorType::Rgba16 => to_8_bit(data),
        _ => data,
    };
    let profile = icc.map(ColorProfile::new_from_slice);
    let is_grey = matches!(
        color.channel_count(),
        1 | 2 // L or LA
    );

    if is_grey {
        // One value per pixel, so a profile becomes a 256-entry table.
        let mut table: [[u8; 3]; 256] = std::array::from_fn(|i| [i as u8; 3]);
        let ok = match &profile {
            None => true,
            Some(Ok(p)) => match grey_table(p) {
                Some(t) => {
                    table = t;
                    true
                }
                None => false,
            },
            Some(Err(_)) => false,
        };
        let has_alpha = color.has_alpha();
        let step = if has_alpha { 2 } else { 1 };
        let mut out = try_with_capacity(data.len() / step * 4)?;
        for p in data.chunks_exact(step) {
            let [r, g, b] = table[usize::from(p[0])];
            out.extend_from_slice(&[r, g, b, if has_alpha { p[1] } else { 255 }]);
        }
        return Ok((out, ok));
    }

    let mut rgba = if color.has_alpha() {
        data
    } else {
        let mut out = try_with_capacity(data.len() / 3 * 4)?;
        for p in data.as_chunks::<3>().0 {
            out.extend_from_slice(&[p[0], p[1], p[2], 255]);
        }
        out
    };
    let ok = match profile {
        None => true,
        Some(Ok(p)) => convert_rgb(&p, &mut rgba),
        Some(Err(_)) => false,
    };
    Ok((rgba, ok))
}

/// Rounds native-endian 16-bit samples to 8 bits, reusing the buffer.
fn to_8_bit(mut data: Vec<u8>) -> Vec<u8> {
    let len = data.len() / 2;
    for i in 0..len {
        let v = u32::from(u16::from_ne_bytes([data[2 * i], data[2 * i + 1]]));
        data[i] = ((v * 255 + 32_767) / 65_535) as u8;
    }
    data.truncate(len);
    data
}

fn grey_table(profile: &ColorProfile) -> Option<[[u8; 3]; 256]> {
    let (layout, input): (_, Vec<u8>) = match profile.color_space {
        DataColorSpace::Gray => (Layout::Gray, (0..=255).collect()),
        // Some writers attach an RGB profile to grey pixels.
        DataColorSpace::Rgb => (Layout::Rgb, (0..=255).flat_map(|v| [v; 3]).collect()),
        _ => return None,
    };
    let transform = profile
        .create_transform_8bit(
            layout,
            &ColorProfile::new_srgb(),
            Layout::Rgb,
            TransformOptions::default(),
        )
        .ok()?;
    let mut out = [0u8; 768];
    transform.transform(&input, &mut out).ok()?;
    let rgb = out.as_chunks::<3>().0;
    Some(std::array::from_fn(|i| rgb[i]))
}

/// Converts in place. On failure the pixels are left as they were.
fn convert_rgb(profile: &ColorProfile, rgba: &mut [u8]) -> bool {
    const CHUNK: usize = 4096 * 4;
    if profile.color_space != DataColorSpace::Rgb {
        return false;
    }
    let Ok(transform) = profile.create_transform_8bit(
        Layout::Rgba,
        &ColorProfile::new_srgb(),
        Layout::Rgba,
        TransformOptions::default(),
    ) else {
        return false;
    };
    let mut source = [0u8; CHUNK];
    let mut target = [0u8; CHUNK];
    // Failure depends on the profile and buffer shape, not the values, so test it once first.
    if transform.transform(&source, &mut target).is_err() {
        return false;
    }
    for chunk in rgba.chunks_mut(CHUNK) {
        let source = &mut source[..chunk.len()];
        source.copy_from_slice(chunk);
        if transform.transform(source, chunk).is_err() {
            return false;
        }
        // Alpha is not colour.
        for (out, src) in chunk.as_chunks_mut::<4>().0.iter_mut().zip(source.as_chunks::<4>().0) {
            out[3] = src[3];
        }
    }
    true
}

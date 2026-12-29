//! Separate test binary, because it replaces the global allocator.
mod common;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

use engine::{Limits, decode};

struct Recorder;
static LARGEST: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Recorder {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LARGEST.fetch_max(layout.size(), Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Recorder = Recorder;

#[test]
fn huge_dimensions_are_rejected_without_a_large_allocation() {
    for name in ["huge.png", "huge.jpg", "huge.webp"] {
        let bytes = common::fixture(name);
        LARGEST.store(0, Relaxed);
        let error = decode(&bytes, &Limits::default()).unwrap_err();
        assert_eq!(error.code(), "too_large", "{name}");
        let largest = LARGEST.load(Relaxed);
        assert!(largest < 1_000_000, "{name} allocated {largest} bytes at once");
    }
}

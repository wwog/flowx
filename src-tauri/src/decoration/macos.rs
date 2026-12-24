use std::{cell::RefCell, collections::HashSet, time::Duration};

use dispatch2::{DispatchQueue, DispatchTime};
use objc2::{
    AnyThread, ClassType, DefinedClass, MainThreadOnly, define_class, msg_send, rc::Retained,
};
use objc2_app_kit::{
    NSAutoresizingMaskOptions as Mask, NSEvent, NSResponder, NSTrackingArea,
    NSTrackingAreaOptions as Tracking, NSView, NSWindow, NSWindowOrderingMode, NSWindowStyleMask,
};
use objc2_foundation::{MainThreadMarker, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize};
use tauri::{AppHandle, Manager, WebviewWindow};

use super::{Rect, placement};

// AppKit moves attached windows synchronously. Only edge fitting needs a trailing pass.
thread_local! {
    static PENDING: RefCell<HashSet<String>> = RefCell::default();
}

pub(super) fn schedule(app: &AppHandle, label: &str) {
    if PENDING.with_borrow(|pending| pending.contains(label)) {
        return;
    }
    PENDING.with_borrow_mut(|pending| pending.insert(label.to_owned()));
    let app = app.clone();
    let label = label.to_owned();
    let next = DispatchTime::try_from(Duration::from_millis(16)).unwrap();
    DispatchQueue::main()
        .after(next, move || {
            PENDING.with_borrow_mut(|pending| pending.remove(&label));
            super::sync(&app, &label, false);
        })
        .unwrap();
}

fn native(window: &WebviewWindow, _: MainThreadMarker) -> tauri::Result<Retained<NSWindow>> {
    let ptr = window.ns_window()?.cast::<NSWindow>();
    // The live window lends us its NSWindow on the main thread.
    unsafe { Retained::retain(ptr) }.ok_or(tauri::Error::InvalidWindowHandle)
}

fn logical(frame: NSRect) -> Rect {
    Rect {
        x: frame.origin.x.round() as i32,
        y: -(frame.origin.y + frame.size.height).round() as i32,
        w: frame.size.width.round() as i32,
        h: frame.size.height.round() as i32,
    }
}

pub(super) fn position(
    owner: &WebviewWindow,
    child: &WebviewWindow,
    piece: &str,
) -> tauri::Result<()> {
    let Some(mtm) = MainThreadMarker::new() else {
        let (parent, panel, piece) = (owner.clone(), child.clone(), piece.to_owned());
        return owner.run_on_main_thread(move || {
            let _ = position(&parent, &panel, &piece);
        });
    };
    let parent = native(owner, mtm)?;
    let panel = native(child, mtm)?;
    let target = parent
        .screen()
        .filter(|_| {
            parent.isVisible()
                && !parent.isMiniaturized()
                && !parent.styleMask().contains(NSWindowStyleMask::FullScreen)
        })
        .and_then(|screen| {
            placement(
                piece,
                logical(parent.frame()),
                logical(screen.visibleFrame()),
            )
        });
    let Some(rect) = target else {
        if panel.isVisible() {
            hover(child, false);
            panel.orderOut(None);
        }
        return Ok(());
    };
    if logical(panel.frame()) != rect {
        let frame = NSRect::new(
            NSPoint::new(rect.x as f64, -rect.bottom() as f64),
            NSSize::new(rect.w as f64, rect.h as f64),
        );
        panel.setFrame_display(frame, true);
    }
    // orderOut can detach a child. Reattach above its own owner without activating it.
    if panel.parentWindow().is_none() {
        // Each panel belongs to exactly one workbench, never to another panel.
        unsafe { parent.addChildWindow_ordered(&panel, NSWindowOrderingMode::Above) };
    }
    if !panel.isVisible() {
        panel.orderFront(None);
    }
    Ok(())
}

fn hover(child: &WebviewWindow, inside: bool) {
    let _ = child.eval(format!(
        "document.documentElement.dataset.hover = '{inside}'"
    ));
}

define_class!(
    #[unsafe(super(NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = (AppHandle, String)]
    #[name = "FlowxDecorationTrackingView"]
    struct HoverView;

    impl HoverView {
        #[unsafe(method(mouseEntered:))]
        fn enter(&self, _: &NSEvent) { self.update(true); }

        #[unsafe(method(mouseExited:))]
        fn exit(&self, _: &NSEvent) { self.update(false); }

        // Leave clicks, including the very first one, to the underlying web content.
        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, _: NSPoint) -> Option<Retained<NSView>> { None }
    }
);

impl HoverView {
    fn update(&self, inside: bool) {
        let (app, label) = self.ivars();
        if let Some(child) = app.get_webview_window(label) {
            hover(&child, inside);
        }
    }
}

pub(super) fn track_hover(child: &WebviewWindow) {
    let window = child.clone();
    let _ = child.run_on_main_thread(move || {
        let mtm = MainThreadMarker::new().unwrap();
        let Ok(panel) = native(&window, mtm) else {
            return;
        };
        let Some(content) = panel.contentView() else {
            return;
        };
        let bounds = content.bounds();
        if !content
            .subviews()
            .iter()
            .any(|v| v.isKindOfClass(HoverView::class()))
        {
            let view = HoverView::alloc(mtm)
                .set_ivars((window.app_handle().clone(), window.label().into()));
            // The view owns its tracking area for the lifetime of the content view.
            let view: Retained<HoverView> =
                unsafe { msg_send![super(view), initWithFrame: bounds] };
            view.setAutoresizingMask(Mask::ViewWidthSizable | Mask::ViewHeightSizable);
            let options =
                Tracking::MouseEnteredAndExited | Tracking::ActiveAlways | Tracking::InVisibleRect;
            let area = unsafe {
                NSTrackingArea::initWithRect_options_owner_userInfo(
                    NSTrackingArea::alloc(),
                    bounds,
                    options,
                    Some(&view),
                    None,
                )
            };
            view.addTrackingArea(&area);
            content.addSubview(&view);
        }
        let cursor = panel.mouseLocationOutsideOfEventStream();
        hover(
            &window,
            panel.isVisible()
                && cursor.x >= 0.
                && cursor.x < bounds.size.width
                && cursor.y >= 0.
                && cursor.y < bounds.size.height,
        );
    });
}

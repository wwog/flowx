#[path="../src/decoration.rs"] mod decoration;
use tauri::{Manager, WebviewWindowBuilder,WebviewUrl,WebviewWindow,LogicalPosition};
use std::{thread,time::Duration};
use objc2::{msg_send,runtime::AnyObject};
fn sample(owner:&WebviewWindow, child:&WebviewWindow, name:&'static str) {
    thread::sleep(Duration::from_millis(230));
    let c=child.clone(); let o=owner.clone();
    child.run_on_main_thread(move||{
        let p=c.ns_window().unwrap().cast::<AnyObject>();
        let parent:*mut AnyObject=unsafe{msg_send![&*p,parentWindow]};
        let pos=o.outer_position().unwrap();
        let sz=o.outer_size().unwrap(); let pt=c.outer_position().unwrap();
        let scale=o.scale_factor().unwrap(); if name=="show" {eprintln!("work={:?}",o.current_monitor().unwrap().unwrap().work_area());}
        eprintln!("{} attached={} visible={} owner={:?} size={:?} child={:?} size={:?} offset={:?} ",name,parent==o.ns_window().unwrap().cast(),c.is_visible().unwrap(),pos,sz,pt,c.outer_size().unwrap(), ((pt.x-pos.x-sz.width as i32) as f64/scale,(pt.y-pos.y)as f64/scale));
    }).unwrap();
    thread::sleep(Duration::from_millis(60));
}
fn main(){
tauri::Builder::default().setup(|app|{
    let base=tauri::Url::parse(&std::env::args().nth(1).unwrap())?;
    let owner=WebviewWindowBuilder::new(app,"test",WebviewUrl::External(base.join("/api/festivals/decoration/national")?)).inner_size(1320.,860.).center().visible(false).title_bar_style(tauri::TitleBarStyle::Overlay).build()?;
    let handle=app.handle().clone();
    thread::spawn(move ||{
        let check=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||{
            decoration::set(&owner,&base,Some("christmas".into())).unwrap();
            let child=handle.get_webview_window("__decoration-test--christmas").unwrap();
            sample(&owner,&child,"hidden");
            owner.show().unwrap();owner.set_focus().unwrap();
            sample(&owner,&child,"show");
            owner.set_position(LogicalPosition::new(110.,100.)).unwrap();
            sample(&owner,&child,"move");
            owner.set_position(LogicalPosition::new(110.,130.)).unwrap();
            sample(&owner,&child,"return");
            child.hide().unwrap();
            sample(&owner,&child,"hidden child");
            owner.set_position(LogicalPosition::new(202.,190.)).unwrap();
            sample(&owner,&child,"after hide & move");
            decoration::set(&owner,&base,None).unwrap();
            thread::sleep(Duration::from_millis(100));
            decoration::set(&owner,&base,Some("christmas".into())).unwrap();
            let child=handle.get_webview_window("__decoration-test--christmas").unwrap();
            sample(&owner,&child,"visible initially");
            owner.set_position(LogicalPosition::new(208.,191.)).unwrap();
            sample(&owner,&child,"re-move");
            decoration::set(&owner,&base,None).unwrap();
        }));
        handle.exit(if check.is_err(){1}else{0});
    });
    Ok(())
}).build(tauri::generate_context!()).unwrap().run(|app,e| if let tauri::RunEvent::WindowEvent{label,event,..}=e {if label=="test"{decoration::track(app,&label,&event)}});
}

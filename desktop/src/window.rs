//! 單機版的視窗：主視窗操作，看板放在另一個螢幕

use std::path::{Path, PathBuf};

use tao::dpi::{LogicalSize, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{IconExtWindows, WindowExtWindows};
use tao::window::{Fullscreen, Icon, Window, WindowBuilder};
use windows::core::HSTRING;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Input::KeyboardAndMouse::SetActiveWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, IsIconic, MessageBoxW, SetForegroundWindow, ShowWindow, MB_ICONERROR, MB_ICONINFORMATION, MB_OK, MESSAGEBOX_STYLE, SW_RESTORE,
};
use wry::{NewWindowResponse, PermissionKind, PermissionResponse, WebContext, WebView, WebViewBuilder};

const TITLE: &str = "活動報到系統（單機版）";

/// 網頁不能自己佔滿螢幕，看板上的「全螢幕」要請視窗處理。按 Esc 離開，才有標題列可以關閉
const BOARD_SCRIPT: &str = "
Element.prototype.requestFullscreen = async () => ipc.postMessage('full');
addEventListener('keydown', e => { if (e.key === 'Escape') ipc.postMessage('window'); });
";

enum Ask {
    OpenBoard(String),
    BoardFullscreen(bool),
    /// 存好的位置，失敗時是 None
    Downloaded(Option<PathBuf>),
}

struct Board {
    // 先關閉網頁再關閉視窗
    _view: WebView,
    window: Window,
    /// 開在另一個螢幕。那個螢幕拔掉後，Windows 會把看板搬來蓋住主視窗
    on_other_screen: bool,
}

/// 主視窗以外的第一個螢幕
fn other_screen<M: PartialEq>(mut screens: impl Iterator<Item = M>, main: Option<&M>) -> Option<M> {
    screens.find(|s| Some(s) != main)
}

/// 標題列與工作列的圖示，依螢幕縮放比例取對應的大小才不會模糊
fn set_icon(window: &Window) {
    let icon = |size: f64| Icon::from_resource(1, Some(PhysicalSize::new(size, size).cast())).ok();
    window.set_window_icon(icon(16.0 * window.scale_factor()));
    window.set_taskbar_icon(icon(32.0 * window.scale_factor()));
}

/// 開啟主視窗，關閉主視窗就結束程式
pub fn run(origin: String, data_dir: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let events = EventLoopBuilder::<Ask>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title(TITLE)
        .with_inner_size(LogicalSize::new(1280, 800))
        .with_maximized(true)
        .build(&events)?;
    set_icon(&window);
    // 預設會寫在執行檔旁邊，隨身碟或唯讀資料夾會失敗
    let mut context = WebContext::new(Some(data_dir.join("webview")));
    let (proxy, downloads) = (events.create_proxy(), events.create_proxy());
    let boards = format!("{origin}/board/");
    let _view = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(&origin)
        .with_new_window_req_handler(move |url, _| {
            if url.starts_with(&boards) {
                let _ = proxy.send_event(Ask::OpenBoard(url));
            }
            NewWindowResponse::Deny
        })
        // 不跳出「想要下載多個檔案」，按到封鎖就再也不能下載
        .with_permission_handler(|kind| match kind {
            PermissionKind::AutomaticDownloads => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        // 存在 Windows 的「下載」資料夾，同名檔案會自動加編號
        .with_download_started_handler(|_, _| true)
        .with_download_completed_handler(move |_, path, ok| {
            let _ = downloads.send_event(Ask::Downloaded(path.filter(|_| ok)));
        })
        .build(&window)?;

    let proxy = events.create_proxy();
    let mut board: Option<Board> = None;
    events.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(Ask::OpenBoard(url)) => {
                board = None;
                match open_board(target, &window, &mut context, &proxy, &url) {
                    Ok(b) => {
                        // 全螢幕視窗一建立就會搶走焦點，掃描器會輸入到看板
                        if b.on_other_screen {
                            let _ = unsafe { SetActiveWindow(handle(&window)) };
                        }
                        board = Some(b);
                    }
                    Err(e) => message(Some(&window), &format!("看板打不開：{e}"), MB_ICONERROR),
                }
            }
            Event::UserEvent(Ask::BoardFullscreen(on)) => {
                if let Some(b) = &board {
                    b.window.set_fullscreen(on.then_some(Fullscreen::Borderless(None)));
                }
            }
            Event::UserEvent(Ask::Downloaded(Some(path))) => message(Some(&window), &format!("已下載到：\n{}", path.display()), MB_ICONINFORMATION),
            Event::UserEvent(Ask::Downloaded(None)) => message(Some(&window), "下載失敗，請確認磁碟還有空間後再試一次。", MB_ICONERROR),
            Event::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } if window_id == window.id() => {
                *flow = ControlFlow::Exit;
            }
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => board = None,
            Event::WindowEvent { window_id, event: WindowEvent::Moved(_), .. }
                if board.as_ref().is_some_and(|b| {
                    window_id == b.window.id()
                        && b.on_other_screen
                        && b.window.fullscreen().is_some()
                        && b.window.current_monitor() == window.current_monitor()
                }) =>
            {
                board = None
            }
            _ => {}
        }
    })
}

/// 有第二螢幕就佔滿那個螢幕，只有一個螢幕就開一般視窗
fn open_board(
    target: &EventLoopWindowTarget<Ask>,
    main: &Window,
    context: &mut WebContext,
    proxy: &EventLoopProxy<Ask>,
    url: &str,
) -> Result<Board, Box<dyn std::error::Error>> {
    let screen = other_screen(main.available_monitors(), main.current_monitor().as_ref());
    let on_other_screen = screen.is_some();
    let builder = WindowBuilder::new().with_focused(false).with_inner_size(LogicalSize::new(960, 540));
    let window = match screen {
        Some(s) => builder.with_title("得獎看板").with_position(s.position()).with_fullscreen(Some(Fullscreen::Borderless(Some(s)))),
        None => builder.with_title("得獎看板（只找到一個螢幕，接投影機要按 Win+P 選「延伸」）"),
    }
    .build(target)?;
    set_icon(&window);
    let proxy = proxy.clone();
    let view = WebViewBuilder::new_with_web_context(context)
        .with_url(url)
        .with_focused(false)
        .with_initialization_script(BOARD_SCRIPT)
        .with_ipc_handler(move |r| {
            let _ = proxy.send_event(Ask::BoardFullscreen(r.body() == "full"));
        })
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .build(&window)?;
    Ok(Board { _view: view, window, on_other_screen })
}

/// 切到已經開啟的主視窗，沒有找到就回傳 false
pub fn focus_running() -> bool {
    unsafe {
        let Ok(w) = FindWindowW(None, &HSTRING::from(TITLE)) else { return false };
        if IsIconic(w).as_bool() {
            let _ = ShowWindow(w, SW_RESTORE);
        }
        let _ = SetForegroundWindow(w);
    }
    true
}

pub fn alert(text: &str) {
    message(None, text, MB_ICONERROR);
}

fn handle(w: &Window) -> HWND {
    HWND(w.hwnd() as _)
}

fn message(owner: Option<&Window>, text: &str, icon: MESSAGEBOX_STYLE) {
    unsafe { MessageBoxW(owner.map(handle), &HSTRING::from(text), &HSTRING::from(TITLE), MB_OK | icon) };
}

#[cfg(test)]
mod tests {
    use super::other_screen;

    #[test]
    fn board_goes_to_a_screen_without_the_main_window() {
        assert_eq!(other_screen(["筆電", "投影機"].into_iter(), Some(&"筆電")), Some("投影機"));
        assert_eq!(other_screen(["筆電", "投影機"].into_iter(), Some(&"投影機")), Some("筆電"));
        assert_eq!(other_screen(["筆電"].into_iter(), Some(&"筆電")), None);
    }
}

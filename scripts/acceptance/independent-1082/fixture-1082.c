// Independent non-author acceptance fixture for PR #1082 (#723).
// Two fictional windows, compiled from this one file:
//   (default)                 -> "ledger posting board": the target page window
//   IND1082_ROLE_FOREIGN      -> "community notice board": a foreign topmost
//                                window that starts hidden and appears on command
// Repo-owned fictional content only. The program injects no input, enumerates
// no other window and reports its own geometry in physical pixels (it makes
// itself per-monitor-V2 aware, like the product's own capture).
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <stdio.h>
#include <string.h>
#include <wchar.h>

#ifdef IND1082_ROLE_FOREIGN
#define ROLE_TARGET 0
#else
#define ROLE_TARGET 1
#endif

typedef BOOL (WINAPI *FnSetContext)(HANDLE);

static HWND g_win = NULL, g_modal = NULL;
static HFONT g_font = NULL;
static wchar_t g_ready[1024], g_cmd[1024], g_cmd_ack[1024];
static int g_phase = 0, g_visible = 0, g_per_monitor = 0;
static const wchar_t *k_marker_a = L"POSTENTRY1082";
static const wchar_t *k_marker_b = L"REVISION1082";
static const wchar_t *k_notice = L"NOTICE1082";

static void enter_per_monitor_v2(void) {
  HMODULE user32 = GetModuleHandleW(L"user32.dll");
  FnSetContext set_context = user32 ? (FnSetContext)(void (*)(void))GetProcAddress(user32, "SetProcessDpiAwarenessContext") : NULL;
  g_per_monitor = set_context && set_context((HANDLE)(INT_PTR)-4) ? 1 : 0;
}

static UINT window_dpi(HWND h) {
  HDC dc = GetDC(h);
  if (!dc) return 0;
  int dpi = GetDeviceCaps(dc, LOGPIXELSX);
  ReleaseDC(h, dc);
  return dpi > 0 ? (UINT)dpi : 0;
}

// UTF-8 bytes published by an atomic replace: a reader never sees a partial
// receipt and never has to guess the encoding.
static void publish(const char *utf8) {
  wchar_t pending[1100];
  swprintf(pending, 1100, L"%ls.pending", g_ready);
  HANDLE h = CreateFileW(pending, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) return;
  DWORD written = 0;
  WriteFile(h, utf8, (DWORD)strlen(utf8), &written, NULL);
  CloseHandle(h);
  MoveFileExW(pending, g_ready, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
}

static void write_receipt(void) {
  char json[1024];
  RECT r, c;
  POINT origin;
  GetWindowRect(g_win, &r);
  GetClientRect(g_win, &c);
  origin.x = 0; origin.y = 0;
  ClientToScreen(g_win, &origin);
  UINT dpi = window_dpi(g_win);
  if (ROLE_TARGET) {
    _snprintf_s(json, sizeof json, _TRUNCATE,
      "{\"hwnd\":%lld,\"rect\":{\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld},"
      "\"clientOrigin\":{\"x\":%ld,\"y\":%ld},"
      "\"client\":{\"x\":0,\"y\":0,\"width\":%ld,\"height\":%ld},"
      "\"dpi\":%u,\"scale\":%.4f,\"perMonitorV2\":%s,\"foreground\":%s,\"iconic\":%s,\"modal\":%s,"
      "\"foregroundHwnd\":%lld,\"phase\":%d}",
      (long long)(LONG_PTR)g_win, r.left, r.top, r.right - r.left, r.bottom - r.top,
      origin.x, origin.y, c.right, c.bottom,
      dpi, dpi ? dpi / 96.0 : 0.0, g_per_monitor ? "true" : "false",
      GetForegroundWindow() == g_win ? "true" : "false", IsIconic(g_win) ? "true" : "false",
      g_modal ? "true" : "false", (long long)(LONG_PTR)GetForegroundWindow(), g_phase);
  } else {
    _snprintf_s(json, sizeof json, _TRUNCATE,
      "{\"hwnd\":%lld,\"rect\":{\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld},"
      "\"dpi\":%u,\"scale\":%.4f,\"perMonitorV2\":%s,\"visible\":%s,\"topmost\":%s}",
      (long long)(LONG_PTR)g_win, r.left, r.top, r.right - r.left, r.bottom - r.top,
      dpi, dpi ? dpi / 96.0 : 0.0, g_per_monitor ? "true" : "false",
      g_visible ? "true" : "false", (GetWindowLongPtrW(g_win, GWL_EXSTYLE) & WS_EX_TOPMOST) ? "true" : "false");
  }
  publish(json);
}

// The command file is plain ASCII written by the driver.
static int read_command(wchar_t *out, int cap) {
  HANDLE h = CreateFileW(g_cmd, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) return 0;
  char buf[160];
  DWORD read = 0;
  ReadFile(h, buf, (DWORD)(sizeof buf - 1), &read, NULL);
  CloseHandle(h);
  buf[read] = 0;
  return MultiByteToWideChar(CP_UTF8, 0, buf, -1, out, cap) > 0;
}

static void acknowledge(void) {
  if (!g_cmd_ack[0]) return;
  HANDLE a = CreateFileW(g_cmd_ack, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (a != INVALID_HANDLE_VALUE) CloseHandle(a);
}

// The same foreground request the product's own capture and input scripts use.
static void request_foreground(HWND h) {
  DWORD foreground_thread = GetWindowThreadProcessId(GetForegroundWindow(), NULL);
  DWORD own_thread = GetCurrentThreadId();
  if (foreground_thread && foreground_thread != own_thread) AttachThreadInput(own_thread, foreground_thread, TRUE);
  SetForegroundWindow(h);
  BringWindowToTop(h);
  if (foreground_thread && foreground_thread != own_thread) AttachThreadInput(own_thread, foreground_thread, FALSE);
}

static void paint(HWND h, HDC dc) {
  RECT r;
  GetClientRect(h, &r);
#if IND1082_ROLE_FOREIGN
  COLORREF bg = RGB(250, 210, 70);
#else
  COLORREF bg = g_modal ? RGB(236, 232, 224) : RGB(244, 246, 250);
#endif
  HBRUSH brush = CreateSolidBrush(bg);
  FillRect(dc, &r, brush);
  DeleteObject(brush);
  SetBkMode(dc, TRANSPARENT);
  if (g_font) SelectObject(dc, g_font);
#if IND1082_ROLE_FOREIGN
  SetTextColor(dc, RGB(24, 24, 24));
  RECT band = r;
  band.top = r.bottom / 3; band.bottom = 2 * r.bottom / 3;
  HBRUSH stripe = CreateSolidBrush(RGB(70, 130, 180));
  FillRect(dc, &band, stripe);
  DeleteObject(stripe);
  DrawTextW(dc, k_notice, -1, &r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
#else
  SetTextColor(dc, RGB(20, 24, 32));
  RECT line = r;
  line.top = r.bottom / 12;
  line.bottom = line.top + r.bottom / 3;
  DrawTextW(dc, L"LEDGER POSTING BOARD 1082", -1, &line, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
  line.top = r.bottom / 2;
  line.bottom = line.top + r.bottom / 3;
  DrawTextW(dc, g_modal ? L"DECISION PENDING 1082" : (g_phase ? k_marker_b : k_marker_a), -1, &line, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
#endif
}

static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) {
  switch (m) {
    case WM_PAINT: {
      PAINTSTRUCT ps;
      HDC dc = BeginPaint(h, &ps);
      paint(h, dc);
      EndPaint(h, &ps);
      return 0;
    }
    case WM_ERASEBKGND:
      return 1;
    case WM_TIMER:
      return 0;
    case WM_DESTROY:
      if (h == g_win) PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(h, m, w, l);
}

static void apply_command(const wchar_t *cmd) {
  int x, y, cw, ch;
  if (wcsstr(cmd, L"quit")) {
    PostQuitMessage(0);
  } else if (swscanf(cmd, L"move:%d,%d,%d,%d", &x, &y, &cw, &ch) == 4) {
    SetWindowPos(g_win, NULL, x, y, cw, ch, SWP_NOZORDER | SWP_NOACTIVATE);
    InvalidateRect(g_win, NULL, TRUE);
  } else if (wcsstr(cmd, L"report")) {
    write_receipt();
  } else if (ROLE_TARGET && wcsstr(cmd, L"activate")) {
    request_foreground(g_win);
    write_receipt();
  } else if (ROLE_TARGET && wcsstr(cmd, L"repaint")) {
    g_phase = !g_phase;
    InvalidateRect(g_win, NULL, TRUE);
  } else if (ROLE_TARGET && wcsstr(cmd, L"modal-off")) {
    if (g_modal) { DestroyWindow(g_modal); g_modal = NULL; }
    InvalidateRect(g_win, NULL, TRUE);
  } else if (ROLE_TARGET && (swscanf(cmd, L"modal:%d,%d,%d,%d", &x, &y, &cw, &ch) == 4 || wcsstr(cmd, L"modal"))) {
    // "modal:x,y,w,h" places it; "modal" centres it on the page window.
    int placed = cmd[5] == L':';
    if (!g_modal) {
      RECT r;
      GetWindowRect(g_win, &r);
      int mw = placed ? cw : (r.right - r.left) * 2 / 5, mh = placed ? ch : (r.bottom - r.top) / 3;
      int mx = placed ? x : r.left + ((r.right - r.left) - mw) / 2, my = placed ? y : r.top + ((r.bottom - r.top) - mh) / 2;
      g_modal = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"CmsparkIndependent1082Target", L"Posting decision 1082",
        WS_POPUP | WS_BORDER, mx, my, mw, mh, g_win, NULL, GetModuleHandleW(NULL), NULL);
      if (g_modal) { ShowWindow(g_modal, SW_SHOWNOACTIVATE); UpdateWindow(g_modal); }
    }
    write_receipt();
  } else if (!ROLE_TARGET && (swscanf(cmd, L"show:%d,%d,%d,%d", &x, &y, &cw, &ch) == 4 || swscanf(cmd, L"show-active:%d,%d,%d,%d", &x, &y, &cw, &ch) == 4)) {
    // "show": appears without taking the focus; "show-active": also asks for
    // the foreground, the way a real foreign dialog does.
    int activate = wcsstr(cmd, L"show-active") != NULL;
    SetWindowPos(g_win, HWND_TOPMOST, x, y, cw, ch, SWP_SHOWWINDOW | (activate ? 0 : SWP_NOACTIVATE));
    if (activate) request_foreground(g_win);
    g_visible = 1;
    InvalidateRect(g_win, NULL, TRUE);
    UpdateWindow(g_win);
    write_receipt();
  } else if (!ROLE_TARGET && wcsstr(cmd, L"hide")) {
    ShowWindow(g_win, SW_HIDE);
    g_visible = 0;
    write_receipt();
  }
}

static void poll_commands(void) {
  wchar_t buf[160] = {0};
  if (!read_command(buf, 160)) return;
  DeleteFileW(g_cmd);
  apply_command(buf);
  acknowledge();
}

int wmain(int argc, wchar_t **argv) {
  int i;
  for (i = 1; i < argc; i++) {
    if (!wcscmp(argv[i], L"-Ready") && i + 1 < argc) wcsncpy(g_ready, argv[++i], 1023);
    else if (!wcscmp(argv[i], L"-Cmd") && i + 1 < argc) wcsncpy(g_cmd, argv[++i], 1023);
    else if (!wcscmp(argv[i], L"-Ack") && i + 1 < argc) wcsncpy(g_cmd_ack, argv[++i], 1023);
  }
  if (!g_ready[0] || !g_cmd[0] || !g_cmd_ack[0]) return 2;
  enter_per_monitor_v2();
  WNDCLASSEXW wc;
  ZeroMemory(&wc, sizeof wc);
  wc.cbSize = sizeof wc;
  wc.lpfnWndProc = proc;
  wc.hInstance = GetModuleHandleW(NULL);
  wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
#if IND1082_ROLE_FOREIGN
  wc.lpszClassName = L"CmsparkIndependent1082Foreign";
#else
  wc.lpszClassName = L"CmsparkIndependent1082Target";
#endif
  if (!RegisterClassExW(&wc)) return 3;
  g_font = CreateFontW(-40, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
    CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");
#if IND1082_ROLE_FOREIGN
  // Started hidden: it appears only on the driver's command, inside a running task.
  g_win = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, wc.lpszClassName, L"Community Notice Board 1082",
    WS_POPUP | WS_BORDER, 40, 40, 240, 160, NULL, NULL, wc.hInstance, NULL);
  if (!g_win) return 4;
#else
  g_win = CreateWindowExW(0, wc.lpszClassName, L"Ledger Posting Board 1082",
    WS_OVERLAPPEDWINDOW, 40, 40, 640, 480, NULL, NULL, wc.hInstance, NULL);
  if (!g_win) return 4;
  ShowWindow(g_win, SW_SHOWNOACTIVATE);
  UpdateWindow(g_win);
#endif
  write_receipt();
  SetTimer(g_win, 1, 60, NULL);
  MSG msg;
  while (GetMessageW(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
    poll_commands();
  }
  return 0;
}

// GitHub #723 two-frame masking + product describe acceptance host.
// Repo-owned fictional windows only: a page window, our own confirmation
// cockpit (exact self-title token) and a foreign stable dialog. No user window
// is enumerated, no input is injected, no pixel or title leaves this fixture
// beyond the fixed markers and the structured receipt below.
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <stdio.h>
#include <wchar.h>

static HWND g_page = NULL, g_cockpit = NULL, g_dialog = NULL;
static wchar_t g_ready[1024], g_cmd[1024], g_cmd_ack[1024], g_verify_req[1024], g_verified[1024];
static int g_verified_once = 0;
static const wchar_t *k_page = L"PAGE723";
static const wchar_t *k_cockpit = L"COCKPIT723";
static const wchar_t *k_cockpit_b = L"COCKPIT723B";
static const wchar_t *k_dialog = L"DIALOG723";

// UTF-8 bytes, published atomically: a reader never sees a partial receipt and
// never has to guess the encoding (a wide stream would emit UTF-16).
// The scale the companion must be told the registration was measured in.
static double window_scale(HWND h) {
  HDC dc = GetDC(h);
  if (!dc) return 1.0;
  int dpi = GetDeviceCaps(dc, LOGPIXELSX);
  ReleaseDC(h, dc);
  return dpi > 0 ? dpi / 96.0 : 1.0;
}

static void write_receipt(const wchar_t *path) {
  RECT t, c, d;
  GetWindowRect(g_page, &t);
  ZeroMemory(&c, sizeof c);
  ZeroMemory(&d, sizeof d);
  if (g_cockpit) GetWindowRect(g_cockpit, &c);
  if (g_dialog) GetWindowRect(g_dialog, &d);
  wchar_t json[1024];
  int len = swprintf(json, 1024,
    L"{\"hwnd\":%lld,\"cockpit\":%lld,\"dialog\":%lld,\"foreground\":%lld,\"minimized\":%s,"
    L"\"targetRect\":{\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld},"
    L"\"cockpitRect\":{\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld},"
    L"\"dialogRect\":{\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld},\"scale\":%.4f}",
    (long long)(LONG_PTR)g_page, (long long)(LONG_PTR)g_cockpit, (long long)(LONG_PTR)g_dialog,
    (long long)(LONG_PTR)GetForegroundWindow(), IsIconic(g_page) ? L"true" : L"false",
    t.left, t.top, t.right - t.left, t.bottom - t.top,
    c.left, c.top, c.right - c.left, c.bottom - c.top,
    d.left, d.top, d.right - d.left, d.bottom - d.top,
    window_scale(g_page));
  if (len <= 0 || len >= 1024) return;
  char utf8[4096];
  int bytes = WideCharToMultiByte(CP_UTF8, 0, json, len, utf8, (int)sizeof utf8, NULL, NULL);
  if (bytes <= 0 || (size_t)bytes >= sizeof utf8) return;
  wchar_t pending[1100];
  swprintf(pending, 1100, L"%s.pending", path);
  HANDLE h = CreateFileW(pending, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) return;
  DWORD written = 0;
  WriteFile(h, utf8, (DWORD)bytes, &written, NULL);
  CloseHandle(h);
  MoveFileExW(pending, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
}

// The command file is plain ASCII bytes written by the test.
static int read_command(wchar_t *out, int cap) {
  HANDLE h = CreateFileW(g_cmd, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) return 0;
  char buf[128];
  DWORD read = 0;
  ReadFile(h, buf, (DWORD)(sizeof buf - 1), &read, NULL);
  CloseHandle(h);
  buf[read] = 0;
  return MultiByteToWideChar(CP_UTF8, 0, buf, -1, out, cap) > 0;
}

static HWND make_window(HINSTANCE inst, const wchar_t *title, const wchar_t *text, int x, int y, int w, int h, int topmost, COLORREF bg) {
  HWND win = CreateWindowExW(topmost ? WS_EX_TOPMOST : 0, L"CmsparkFixture723", title,
    WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU, x, y, w, h, NULL, NULL, inst, NULL);
  if (!win) return NULL;
  SetPropW(win, L"text", (HANDLE)text);
  // Distinct flat backgrounds: a window moving over another must really change
  // the captured pixels, not just a few glyphs of same-coloured text.
  SetPropW(win, L"bg", (HANDLE)(LONG_PTR)bg);
  ShowWindow(win, SW_SHOWNOACTIVATE);
  UpdateWindow(win);
  return win;
}

static void poll_commands(void) {
  if (GetFileAttributesW(g_verify_req) != INVALID_FILE_ATTRIBUTES && !g_verified_once) {
    g_verified_once = 1;
    write_receipt(g_verified);
  }
  wchar_t buf[64] = {0};
  if (!read_command(buf, 64)) return;
  DeleteFileW(g_cmd);
  if (wcsstr(buf, L"cockpit-move") && g_cockpit) {
    RECT r;
    GetWindowRect(g_cockpit, &r);
    // A large move: the uncovered and newly covered areas both exceed the
    // whole-window dialog threshold, so an unmasked pair really pauses.
    SetWindowPos(g_cockpit, HWND_TOPMOST, r.left + 200, r.top + 100, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE);
    InvalidateRect(g_cockpit, NULL, TRUE);
  } else if (wcsstr(buf, L"cockpit-repaint") && g_cockpit) {
    SetPropW(g_cockpit, L"text", (HANDLE)k_cockpit_b);
    InvalidateRect(g_cockpit, NULL, TRUE);
  } else if (wcsstr(buf, L"cockpit-close") && g_cockpit) {
    DestroyWindow(g_cockpit);
    g_cockpit = NULL;
  } else if (wcsstr(buf, L"dialog-open") && !g_dialog) {
    g_dialog = make_window(GetModuleHandleW(NULL), L"Foreign stable dialog 723", k_dialog, 220, 220, 320, 220, 1, RGB(200, 230, 255));
  } else if (wcsstr(buf, L"quit")) {
    PostQuitMessage(0);
  }
  // The command has been applied; the driver waits for this before capturing.
  if (g_cmd_ack[0]) {
    HANDLE a = CreateFileW(g_cmd_ack, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (a != INVALID_HANDLE_VALUE) CloseHandle(a);
  }
}

static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) {
  switch (m) {
    case WM_PAINT: {
      PAINTSTRUCT ps;
      HDC dc = BeginPaint(h, &ps);
      RECT r;
      GetClientRect(h, &r);
      COLORREF bg = (COLORREF)(LONG_PTR)GetPropW(h, L"bg");
      HBRUSH brush = CreateSolidBrush(bg);
      FillRect(dc, &r, brush);
      DeleteObject(brush);
      SetBkMode(dc, TRANSPARENT);
      SetTextColor(dc, RGB(255 - GetRValue(bg), 255 - GetGValue(bg), 255 - GetBValue(bg)));
      DrawTextW(dc, (const wchar_t *)GetPropW(h, L"text"), -1, &r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
      EndPaint(h, &ps);
      return 0;
    }
    case WM_TIMER:
      poll_commands();
      return 0;
    case WM_DESTROY:
      if (h == g_page) PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(h, m, w, l);
}

int wmain(int argc, wchar_t **argv) {
  int clear = 0;
  // Product default: the cockpit popup is NOT topmost.
  int topmost = 0;
  for (int i = 1; i < argc; i++) {
    if (!wcscmp(argv[i], L"-Mode") && i + 1 < argc) clear = !wcscmp(argv[i + 1], L"clear");
    else if (!wcscmp(argv[i], L"-Topmost") && i + 1 < argc) topmost = !wcscmp(argv[i + 1], L"1");
    else if (!wcscmp(argv[i], L"-Ready") && i + 1 < argc) wcsncpy(g_ready, argv[++i], 1023);
    else if (!wcscmp(argv[i], L"-Cmd") && i + 1 < argc) wcsncpy(g_cmd, argv[++i], 1023);
    else if (!wcscmp(argv[i], L"-Ack") && i + 1 < argc) wcsncpy(g_cmd_ack, argv[++i], 1023);
    else if (!wcscmp(argv[i], L"-VerifyRequest") && i + 1 < argc) wcsncpy(g_verify_req, argv[++i], 1023);
    else if (!wcscmp(argv[i], L"-Verified") && i + 1 < argc) wcsncpy(g_verified, argv[++i], 1023);
  }
  if (!g_ready[0] || !g_cmd[0] || !g_cmd_ack[0] || !g_verify_req[0] || !g_verified[0]) return 2;
  WNDCLASSEXW wc;
  ZeroMemory(&wc, sizeof wc);
  wc.cbSize = sizeof wc;
  wc.lpfnWndProc = proc;
  wc.hInstance = GetModuleHandleW(NULL);
  wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
  wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
  wc.lpszClassName = L"CmsparkFixture723";
  if (!RegisterClassExW(&wc)) return 3;
  g_page = make_window(GetModuleHandleW(NULL), L"CMspark fixed page 723", k_page, 100, 100, 640, 480, 0, RGB(255, 255, 255));
  if (!g_page) return 4;
  SetForegroundWindow(g_page);
  if (!clear) {
    // The owned cockpit covers part of the page client area.
    g_cockpit = make_window(GetModuleHandleW(NULL), L"CMspark Confirmation Cockpit [723]", k_cockpit, 150, 150, 400, 300, topmost, RGB(16, 16, 16));
    if (!g_cockpit) return 5;
  }
  write_receipt(g_ready);
  SetTimer(g_page, 1, 100, NULL);
  MSG msg;
  while (GetMessageW(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  return 0;
}
